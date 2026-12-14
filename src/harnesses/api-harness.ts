import { t } from '../i18n.js';
import type {
    AgentEvent,
    AgentHarness,
    AgentRunRequest,
    AgentSession,
    AgentSessionOptions,
    ChatTurn,
    InferenceProvider,
    ProviderMessage,
    ToolCallResult,
    ToolDefinition,
    ToolExecutionContext,
} from '../types.js';

const DEFAULT_MAX_TOOL_ROUNDS = 20;

/** Options for `makeApiHarness`. */
export interface ApiHarnessOptions {
    /** Most model calls in one turn before it stops with a notice (default 20). */
    maxToolRounds?: number;
}

type WireToolCall = NonNullable<ProviderMessage['toolCalls']>[number];

/** Wraps an inference API in an `AgentHarness` that runs the tool loop itself, keeping each
 *  conversation's wire history append-only so servers can reuse their KV cache. */
export function makeApiHarness(provider: InferenceProvider, options: ApiHarnessOptions = {}): AgentHarness {
    const maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
    return {
        id: provider.id,
        getCapabilities: () => provider.getCapabilities?.() ?? {},
        openSession: session => makeApiSession(provider, session, maxToolRounds),
        async generateText(request) {
            let text = '';
            const stream = provider.streamChat({
                messages: [
                    { role: 'system', content: request.system },
                    { role: 'user', content: request.prompt },
                ],
                maxTokens: request.maxTokens,
                signal: request.signal,
            });
            for await (const event of stream) {
                if (event.kind === 'content') {
                    text += event.text;
                }
            }
            return text;
        },
    };
}

function makeApiSession(
    provider: InferenceProvider,
    options: AgentSessionOptions,
    maxToolRounds: number,
): AgentSession {
    const toolSpecs = options.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
    const toolMap = new Map(options.tools.map(tool => [tool.name, tool]));
    /** The exact messages each assistant turn sent and received, replayed to keep the prefix. */
    let turnWireMessages = new Map<string, ProviderMessage[]>();
    /** Messages for the run in progress; undefined while idle. */
    let steering: string[] | undefined;

    return {
        run,
        steer(text) {
            steering?.push(text);
            return steering !== undefined;
        },
    };

    async function* run(request: AgentRunRequest): AsyncGenerator<AgentEvent> {
        const { context } = request;
        const { signal } = context;
        const messages = buildMessages(request.history);
        const recorded: ProviderMessage[] = [];
        const pending: string[] = steering = [];
        let reachedToolRoundLimit = false;

        try {
            for (let round = 0; round < maxToolRounds; round += 1) {
                if (round > 0) {
                    yield { kind: 'step_end' };
                    if (signal.aborted) {
                        break;
                    }
                }
                deliverSteering();
                if (round === maxToolRounds - 1) {
                    steering = undefined;
                }

                let content = '';
                let reasoning = '';
                const toolCalls: WireToolCall[] = [];
                let finish = 'stop';
                let failure: { error: unknown } | undefined;
                try {
                    const stream = provider.streamChat({
                        messages: [...messages],
                        tools: toolSpecs.length > 0 ? toolSpecs : undefined,
                        effort: request.effort,
                        temperature: request.temperature,
                        maxTokens: request.maxTokens,
                        signal,
                    });
                    for await (const event of stream) {
                        if (event.kind === 'tool_call') {
                            const call = { id: event.id, name: event.name, arguments: event.arguments };
                            toolCalls.push(call);
                            yield { kind: 'tool_start', ...call };
                        } else if (event.kind === 'done') {
                            finish = event.finish;
                            yield { kind: 'metrics', metrics: event.metrics };
                        } else {
                            if (event.kind === 'content') {
                                content += event.text;
                            } else if (event.kind === 'reasoning') {
                                reasoning += event.text;
                            }
                            yield event;
                        }
                        if (signal.aborted) {
                            break;
                        }
                    }
                } catch (error) {
                    // Providers may throw on abort; the partial response is recorded below either way
                    if (!signal.aborted) {
                        failure = { error };
                    }
                }

                if (failure || signal.aborted || finish === 'cancel') {
                    // Omit unexecuted tool calls so wire history never has dangling tool_call IDs.
                    if (content || reasoning) {
                        push(makeAssistantWireMessage(content, reasoning, []));
                    }
                    for (const call of toolCalls) {
                        yield { kind: 'tool_discard', id: call.id };
                    }
                    if (failure) {
                        throw failure.error;
                    }
                    break;
                }

                push(makeAssistantWireMessage(content, reasoning, toolCalls));
                if (toolCalls.length === 0) {
                    if (pending.length > 0 && round + 1 < maxToolRounds) {
                        continue;
                    }
                    break;
                }

                for (const call of toolCalls) {
                    const result: ToolCallResult = signal.aborted
                        ? { ok: false, text: 'Cancelled by user.' }
                        : await executeToolCall(toolMap.get(call.name), call, context);
                    yield { kind: 'tool_end', id: call.id, result };
                    push({ role: 'tool', toolCallId: call.id, content: result.text, pictures: result.pictures });
                }
                if (signal.aborted) {
                    break;
                }
                reachedToolRoundLimit = round === maxToolRounds - 1;
            }

            if (reachedToolRoundLimit) {
                yield { kind: 'notice', text: t('Reached maximum tool rounds ({max}).', { max: maxToolRounds }) };
            }
        } finally {
            steering = undefined;
            // Messages accepted before the run stopped or failed stay in history for the next run.
            deliverSteering();
            if (recorded.length > 0) {
                turnWireMessages.set(context.turnId, recorded);
            }
        }

        function push(message: ProviderMessage): void {
            messages.push(message);
            recorded.push(message);
        }

        function deliverSteering(): void {
            if (pending.length > 0) {
                push({ role: 'user', content: pending.splice(0).join('\n\n') });
            }
        }
    }

    /** Builds wire messages for `history`, forgetting cached turns that are no longer in it. */
    function buildMessages(history: readonly ChatTurn[]): ProviderMessage[] {
        const messages: ProviderMessage[] = [];
        if (options.systemPrompt.length > 0) {
            messages.push({ role: 'system', content: options.systemPrompt });
        }
        const kept = new Map<string, ProviderMessage[]>();
        for (const turn of history) {
            const cached = turnWireMessages.get(turn.id);
            if (cached && cached.length > 0) {
                kept.set(turn.id, cached);
                messages.push(...cached);
            } else {
                messages.push(...convertTurn(turn));
            }
        }
        turnWireMessages = kept;
        return messages;
    }
}

function convertTurn(turn: ChatTurn): ProviderMessage[] {
    if (turn.role === 'user') {
        return [{ role: 'user', content: turn.content, pictures: turn.pictures }];
    }
    const reply: ProviderMessage = { role: 'assistant', content: turn.content, reasoning: turn.reasoning };
    if (!turn.toolCalls?.length) {
        return [reply];
    }
    const messages: ProviderMessage[] = [
        {
            role: 'assistant',
            content: '',
            toolCalls: turn.toolCalls.map(({ id, name, arguments: args }) => ({ id, name, arguments: args })),
        },
        ...turn.toolCalls.map((call): ProviderMessage => ({
            role: 'tool',
            toolCallId: call.id,
            content: call.result?.text ?? '',
            pictures: call.result?.pictures,
        })),
    ];
    if (turn.content || turn.reasoning) {
        messages.push(reply);
    }
    return messages;
}

async function executeToolCall(
    tool: ToolDefinition | undefined,
    call: WireToolCall,
    ctx: ToolExecutionContext,
): Promise<ToolCallResult> {
    if (!tool) {
        return { ok: false, text: `Unknown tool: ${call.name}` };
    }
    const t0 = performance.now();
    try {
        const res = await tool.execute(call.arguments, ctx);
        const ms = res.ms ?? Math.max(0, Math.round(performance.now() - t0));
        return { ...res, ms };
    } catch (err) {
        const ms = Math.max(0, Math.round(performance.now() - t0));
        return {
            ok: false,
            text: err instanceof Error ? err.message : String(err),
            ms,
        };
    }
}

function makeAssistantWireMessage(content: string, reasoning: string, toolCalls: WireToolCall[]): ProviderMessage {
    const msg: ProviderMessage = { role: 'assistant', content };
    if (reasoning.length > 0) {
        msg.reasoning = reasoning;
    }
    if (toolCalls.length > 0) {
        msg.toolCalls = toolCalls;
    }
    return msg;
}
