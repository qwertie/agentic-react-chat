import { FollowupInterrupt } from '../harnesses/api-harness.js';
import {
    parseSocketMessage,
    type HarnessClientMessage,
    type HarnessServerMessage,
    type HarnessSocket,
} from '../harnesses/remote-protocol.js';
import type { AgentHarness, AgentSession, QuestionRecord, ToolCallResult, ToolExecutionContext } from '../types.js';

/** Serves `AgentHarness`es to browsers using `makeRemoteHarnesses`. */
export interface HarnessHost {
    /** Serves one browser connection until it closes, which stops its runs. */
    serve(socket: HarnessSocket): void;
    /** Closes every session. */
    close(): Promise<void>;
}

type CallReply = Extract<HarnessClientMessage, { callId: number }>;

/** Makes a host for `harnesses` (e.g. `makeClaudeCodeHarness()`, `makeCodexHarness()`). Its
 *  sessions outlive connections, so a reloaded page continues them. Accept WebSocket connections
 *  with any server (e.g. the `ws` package) and pass each to `serve`. */
export function makeHarnessHost(harnesses: readonly AgentHarness[]): HarnessHost {
    const sessions = new Map<string, AgentSession>();
    return {
        serve,
        async close() {
            await Promise.allSettled([...sessions.values()].map(session => session.close?.()));
            sessions.clear();
        },
    };

    function serve(socket: HarnessSocket): void {
        const runs = new Map<number, AbortController>();
        const calls = new Map<number, (reply: CallReply | undefined) => void>();
        let nextCallId = 1;

        socket.addEventListener('message', event => {
            void receive(parseSocketMessage<HarnessClientMessage>(event.data));
        });
        socket.addEventListener('close', () => {
            for (const run of runs.values()) {
                run.abort(new Error('the user closed the chat'));
            }
            for (const resolve of calls.values()) {
                resolve(undefined);
            }
        });

        async function receive(message: HarnessClientMessage): Promise<void> {
            if (message.type === 'listModels' || message.type === 'generateText') {
                try {
                    const harness = findHarness(message.harnessId);
                    send(message.type === 'listModels'
                        ? { type: 'models', requestId: message.requestId, models: await harness.listModels?.() ?? [] }
                        : {
                            type: 'text',
                            requestId: message.requestId,
                            text: await harness.generateText?.(message.request) ?? '',
                        });
                } catch (error) {
                    send({ type: 'failed', requestId: message.requestId, error: describeError(error) });
                }
            } else if (message.type === 'run') {
                await run(message);
            } else if (message.type === 'abort') {
                runs.get(message.runId)?.abort(new (message.followup ? FollowupInterrupt : Error)(message.reason));
            } else if (message.type === 'stopAgent') {
                sessions.get(makeSessionKey(message.harnessId, message.threadId))?.stopAgent?.(message.agentId);
            } else if (message.type === 'toolResult' || message.type === 'answer') {
                calls.get(message.callId)?.(message);
                calls.delete(message.callId);
            } else {
                const key = makeSessionKey(message.harnessId, message.threadId);
                await sessions.get(key)?.close?.();
                sessions.delete(key);
            }
        }

        async function run(message: Extract<HarnessClientMessage, { type: 'run' }>): Promise<void> {
            const { runId, threadId, request } = message;
            const abort = new AbortController();
            runs.set(runId, abort);
            try {
                const key = makeSessionKey(message.harnessId, threadId);
                let session = sessions.get(key);
                if (!session) {
                    session = findHarness(message.harnessId).openSession({
                        threadId,
                        systemPrompt: message.systemPrompt,
                        tools: message.tools.map(spec => ({
                            ...spec,
                            execute: async args => {
                                const reply = await callBrowser(callId => ({
                                    type: 'toolCall', runId, callId, name: spec.name, arguments: args,
                                }));
                                return reply?.type === 'toolResult' ? reply.result : failedCall();
                            },
                        })),
                    });
                    sessions.set(key, session);
                }
                const context: ToolExecutionContext = {
                    threadId,
                    turnId: request.turnId,
                    workingFolder: request.workingFolder,
                    signal: abort.signal,
                    askUser: async input => {
                        const reply = await callBrowser(callId => ({ type: 'ask', runId, callId, input }));
                        return reply?.type === 'answer' ? reply.record : cancelledQuestion(input);
                    },
                    openPanelTab: unavailable,
                    emitHtmlLink: unavailable,
                    emitInlineHtml: unavailable,
                };
                for await (const event of session.run({ ...request, context })) {
                    send({ type: 'event', runId, event });
                }
                send({ type: 'end', runId });
            } catch (error) {
                send({ type: 'end', runId, error: describeError(error) });
            } finally {
                runs.delete(runId);
            }
        }

        /** Sends a request to the browser and waits for its reply (`undefined` if it disconnects). */
        function callBrowser(make: (callId: number) => HarnessServerMessage): Promise<CallReply | undefined> {
            const callId = nextCallId++;
            return new Promise(resolve => {
                calls.set(callId, resolve);
                send(make(callId));
            });
        }

        function send(message: HarnessServerMessage): void {
            socket.send(JSON.stringify(message));
        }
    }

    function findHarness(id: string): AgentHarness {
        const harness = harnesses.find(item => item.id === id);
        if (!harness) {
            throw new Error(`The harness host has no harness '${id}'.`);
        }
        return harness;
    }
}

function makeSessionKey(harnessId: string, threadId: string): string {
    return `${harnessId}\n${threadId}`;
}

function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function failedCall(): ToolCallResult {
    return { ok: false, text: 'The tool call got no result.' };
}

function cancelledQuestion(input: Omit<QuestionRecord, 'id' | 'createdAt' | 'status'>): QuestionRecord {
    return { ...input, id: '', createdAt: Date.now(), status: 'cancelled' };
}

function unavailable(): never {
    throw new Error('This is not available on the harness host.');
}
