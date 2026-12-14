// @vitest-environment node
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it, vi } from 'vitest';

import { ChatController } from '../core/ChatController.js';
import {
    makeClaudeCodeHarness,
    makeCodexHarness,
    makeHarnessHost,
    planHarnessInput,
    type ClaudeQuery,
    type CodexTransport,
    type HarnessSocket,
} from '../harness-node/index.js';
import { makeApiHarness } from '../harnesses/api-harness.js';
import { makeRemoteHarnesses } from '../harnesses/remote-harness.js';
import { makeMemoryStore } from '../store/memory-store.js';
import type { ChatTurn, InferenceEvent, InferenceProvider, InferenceRequest, ToolPlugin } from '../types.js';

describe('planHarnessInput', () => {
    const user = (id: string, content: string): ChatTurn => ({ id, role: 'user', content, createdAt: 0 });
    const assistant = (id: string, content: string): ChatTurn => ({ id, role: 'assistant', content, createdAt: 0 });

    it('sends just the new messages to a session that has seen the rest', () => {
        expect(planHarnessInput([], [user('u1', 'Hi')])).toEqual({ fresh: true, text: 'Hi', pictures: [] });
        const history = [user('u1', 'Hi'), assistant('a1', 'Hello'), user('u2', 'More'), user('u3', 'Please')];
        expect(planHarnessInput(['u1', 'a1'], history)).toEqual({ fresh: false, text: 'More\n\nPlease', pictures: [] });
    });

    it('catches the session up on turns another harness did, and starts over after a rewind', () => {
        const history = [user('u1', 'Hi'), assistant('a1', 'Hello'), user('u2', 'Next'), assistant('a2', 'Sure'),
            user('u3', 'Go')];
        const caughtUp = planHarnessInput(['u1', 'a1'], history);
        expect(caughtUp.fresh).toBe(false);
        const transcript = '<earlier-conversation>\nUser: Next\n\nAssistant: Sure\n</earlier-conversation>';
        expect(caughtUp.text).toContain(transcript);
        expect(caughtUp.text).toMatch(/new message:\n\nGo$/);

        const rewound = planHarnessInput(['u1', 'a1', 'u9'], history);
        expect(rewound.fresh).toBe(true);
        expect(rewound.text).toContain('User: Hi\n\nAssistant: Hello');
    });
});

describe('remote harnesses', () => {
    it('runs a harness on a host while the chat\'s tools run in the browser', async () => {
        const { provider, calls } = makeScriptedProvider(async function* (_request, call) {
            if (call === 1) {
                yield { kind: 'tool_call', id: 'c1', name: 'probe', arguments: { x: 1 } };
                yield { kind: 'done', metrics: {}, finish: 'tool_calls' };
                return;
            }
            yield { kind: 'content', text: 'Done' };
            yield { kind: 'done', metrics: {}, finish: 'stop' };
        });
        provider.listModels = async () => [{ id: 'm1', isDefault: true }];
        const toolTurnIds: string[] = [];
        const probe: ToolPlugin = {
            id: 'probe',
            tools: [{
                name: 'probe', description: 'Probes', parameters: { type: 'object' },
                execute: async (args, ctx) => {
                    toolTurnIds.push(ctx.turnId);
                    return { ok: true, text: `probed ${JSON.stringify(args)}` };
                },
            }],
        };
        const ctrl = makeRemoteController(provider, [probe]);
        await ctrl.init();
        expect(ctrl.models).toEqual([{ id: 'm1', isDefault: true, harnessId: 'remote' }]);

        await ctrl.send('go');
        expect(ctrl.turns[1]).toMatchObject({
            content: 'Done',
            toolCalls: [{ id: 'c1', running: false, result: { ok: true, text: 'probed {"x":1}' } }],
        });
        expect(toolTurnIds).toEqual([ctrl.turns[1].id]);
        expect(calls[1].model).toBe('m1');
    });

    it('passes Stop and its reason to the host', async () => {
        const reasons: unknown[] = [];
        const { provider } = makeScriptedProvider(async function* ({ signal }) {
            yield { kind: 'content', text: 'Working' };
            await new Promise(resolve => signal!.addEventListener('abort', resolve, { once: true }));
            reasons.push(signal!.reason);
            throw new Error('aborted');
        });
        const ctrl = makeRemoteController(provider);
        const run = ctrl.send('go');
        await vi.waitFor(() => expect(ctrl.turns.at(-1)?.content).toBe('Working'));
        ctrl.stop();
        await run;
        expect(reasons).toEqual([new Error('the user stopped the agent')]);
        expect(ctrl.turns[1].error).toBeUndefined();
    });
});

describe('makeClaudeCodeHarness', () => {
    it('streams Claude Code\'s turn, serves the chat\'s tools and asks permission in a question', async () => {
        const fake = makeFakeClaude(async function* (userMessage, options) {
            expect(userMessage.message.content).toEqual([{ type: 'text', text: 'List files' }]);
            yield sdk({ type: 'stream_event', parent_tool_use_id: null, event: {
                type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
            yield sdk({ type: 'stream_event', parent_tool_use_id: null, event: {
                type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hmm' } } });
            yield sdk({ type: 'stream_event', parent_tool_use_id: null, event: {
                type: 'content_block_stop', index: 0 } });
            yield sdk({ type: 'assistant', parent_tool_use_id: null, message: {
                content: [{ type: 'tool_use', id: 't1', name: 'mcp__arc__probe', input: { x: 1 } }],
                usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } } });
            const toolResult = await callMcpTool(options, 'probe', { x: 1 });
            const permission = await options.canUseTool!('Bash', { command: 'ls' }, {
                signal: new AbortController().signal, toolUseID: 't2', requestId: 'r2', title: 'Claude wants to run ls',
            });
            yield sdk({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [
                { type: 'tool_result', tool_use_id: 't1', content: toolResult } ] } });
            yield sdk({ type: 'stream_event', parent_tool_use_id: 't9', event: {
                type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'subagent text' } } });
            yield sdk({ type: 'stream_event', parent_tool_use_id: null, event: {
                type: 'content_block_delta', index: 1,
                delta: { type: 'text_delta', text: `Allowed: ${permission?.behavior}` } } });
            yield sdk({ type: 'result', subtype: 'success', errors: [] });
        });
        const probe: ToolPlugin = {
            id: 'probe',
            tools: [{
                name: 'probe',
                description: 'Probes',
                parameters: { type: 'object', properties: { x: { type: 'number' } } },
                execute: async args => ({ ok: true, text: `probed ${args.x}` }),
            }],
        };
        const ctrl = new ChatController({
            harnesses: [makeClaudeCodeHarness({ query: fake.query, cwd: '/repo' })],
            store: makeMemoryStore(), autoTitle: false, plugins: [probe],
        });
        const run = ctrl.send('List files');
        await vi.waitFor(() => expect(ctrl.turns.at(-1)?.questions).toHaveLength(1));
        const question = ctrl.turns.at(-1)!.questions![0];
        expect(question).toMatchObject({ source: 'harness', question: 'Claude wants to run ls', status: 'pending' });
        await ctrl.answerQuestion(question.id, '', ['Allow']);
        await run;

        expect(fake.options[0]).toMatchObject({ cwd: '/repo', permissionMode: 'default' });
        expect(ctrl.turns[1]).toMatchObject({
            reasoning: 'Hmm',
            content: 'Allowed: allow',
            toolCalls: [{ id: 't1', name: 'probe', running: false, result: { ok: true, text: 'probed 1' } }],
            metrics: { promptTokens: 110, outputTokens: 5 },
        });
    });

    it('keeps its session for the next message and changes model in place', async () => {
        const fake = makeFakeClaude(async function* () {
            yield sdk({ type: 'result', subtype: 'success', errors: [] });
        });
        const ctrl = new ChatController({
            harnesses: [makeClaudeCodeHarness({ query: fake.query })], store: makeMemoryStore(), autoTitle: false,
        });
        await ctrl.send('one');
        ctrl.setModel('haiku', 'claude-code');
        await ctrl.send('two');
        expect(fake.options).toHaveLength(1);
        expect(fake.setModel).toHaveBeenCalledWith('haiku');
        expect(fake.received.map(message => message.message.content)).toEqual([
            [{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two' }],
        ]);
    });
});

describe('Claude Code subagents', () => {
    it('nests a Task subagent\'s messages under its tool call and stops it through stopTask', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
            release = resolve;
        });
        const fake = makeFakeClaude(async function* () {
            yield sdk({ type: 'assistant', parent_tool_use_id: null, message: {
                content: [{ type: 'tool_use', id: 'task1', name: 'Agent', input: { description: 'Search' } }],
                usage: { input_tokens: 1, output_tokens: 1 } } });
            yield sdk({ type: 'system', subtype: 'task_started', task_id: 'tk1', tool_use_id: 'task1',
                description: 'Search', subagent_type: 'Explore' });
            yield sdk({ type: 'stream_event', parent_tool_use_id: 'task1', event: {
                type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub text' } } });
            yield sdk({ type: 'assistant', parent_tool_use_id: 'task1', message: {
                content: [{ type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'x' } }] } });
            yield sdk({ type: 'user', parent_tool_use_id: 'task1', message: { role: 'user', content: [
                { type: 'tool_result', tool_use_id: 'g1', content: 'found' } ] } });
            await gate;
            yield sdk({ type: 'system', subtype: 'task_notification', task_id: 'tk1', tool_use_id: 'task1',
                status: 'stopped' });
            yield sdk({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [
                { type: 'tool_result', tool_use_id: 'task1', content: 'Stopped' } ] } });
            yield sdk({ type: 'result', subtype: 'success', errors: [] });
        });
        const ctrl = new ChatController({
            harnesses: [makeClaudeCodeHarness({ query: fake.query })], store: makeMemoryStore(), autoTitle: false,
        });
        const run = ctrl.send('Search');
        await vi.waitFor(() => expect(ctrl.turns.at(-1)?.toolCalls?.[0]?.agent?.turn.toolCalls).toHaveLength(1));
        expect(ctrl.runningSubagents).toBe(1);
        ctrl.stopAgent('task1');
        expect(fake.stopTask).toHaveBeenCalledWith('tk1');
        release();
        await run;

        expect(ctrl.turns[1].toolCalls).toMatchObject([{
            id: 'task1',
            result: { text: 'Stopped' },
            agent: { name: 'Explore', status: 'stopped', turn: {
                content: 'sub text', toolCalls: [{ id: 'g1', name: 'Grep', result: { text: 'found' } }] } },
        }]);
    });
});

describe('makeCodexHarness', () => {
    it('runs a Codex turn with its own and the chat\'s tools, asking approval in a question', async () => {
        const codex = makeFakeCodex();
        const probe: ToolPlugin = {
            id: 'probe',
            tools: [{
                name: 'probe', description: 'Probes', parameters: { type: 'object' },
                execute: async () => ({ ok: true, text: 'probed' }),
            }],
        };
        const ctrl = new ChatController({
            harnesses: [makeCodexHarness({ connect: () => codex.transport, cwd: '/repo' })],
            store: makeMemoryStore(), autoTitle: false, plugins: [probe],
        });
        await ctrl.init();
        expect(ctrl.models).toEqual([
            { id: 'gpt-luna', name: 'Luna', isDefault: true, efforts: ['low', 'high'], harnessId: 'codex' },
        ]);
        codex.onTurn = async () => {
            codex.notify('item/agentMessage/delta', { delta: 'Running.' });
            codex.notify('item/started', { item: { type: 'commandExecution', id: 'i1', command: 'ls', cwd: '/repo' } });
            const approval = await codex.ask('item/commandExecution/requestApproval', { itemId: 'i1', command: 'ls' });
            codex.notify('item/completed', { item: {
                type: 'commandExecution', id: 'i1', status: 'completed', aggregatedOutput: 'a.ts', exitCode: 0 } });
            const toolReply = await codex.ask('item/tool/call', { callId: 'c', tool: 'probe', arguments: {} });
            codex.notify('item/agentMessage/delta', { delta: JSON.stringify([approval, toolReply]) });
            codex.notify('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 20, outputTokens: 7 } } });
            codex.notify('turn/completed', { turn: { id: 'turn1', status: 'completed' } });
        };
        const run = ctrl.send('List');
        await vi.waitFor(() => expect(ctrl.turns.at(-1)?.questions).toHaveLength(1));
        const question = ctrl.turns.at(-1)!.questions![0];
        expect(question).toMatchObject({ source: 'harness', detail: 'ls' });
        await ctrl.answerQuestion(question.id, '', ['Allow for this session']);
        await run;

        expect(codex.requests.find(request => request.method === 'thread/start')?.params).toMatchObject({
            cwd: '/repo', dynamicTools: [{ type: 'function', name: 'probe' }],
        });
        expect(ctrl.turns[1]).toMatchObject({
            content: 'Running.\n\n[{"decision":"acceptForSession"},'
                + '{"success":true,"contentItems":[{"type":"inputText","text":"probed"}]}]',
            toolCalls: [{ id: 'i1', name: 'shell', arguments: { command: 'ls', cwd: '/repo' },
                result: { ok: true, text: 'a.ts\n(exit code 0)' } }],
            metrics: { promptTokens: 20, outputTokens: 7 },
        });
    });
});

function makeRemoteController(provider: InferenceProvider, plugins: ToolPlugin[] = []): ChatController {
    const [client, server] = makeSocketPair();
    makeHarnessHost([makeApiHarness({ ...provider, id: 'remote' })]).serve(server);
    const harnesses = makeRemoteHarnesses({ connect: async () => client, harnesses: [{ id: 'remote' }] });
    return new ChatController({ harnesses, store: makeMemoryStore(), autoTitle: false, plugins });
}

/** Two connected in-memory sockets. */
function makeSocketPair(): [HarnessSocket, HarnessSocket] {
    const a = new FakeSocket();
    const b = new FakeSocket();
    a.peer = b;
    b.peer = a;
    return [a, b];
}

class FakeSocket implements HarnessSocket {
    peer: FakeSocket | undefined;
    private readonly listeners: { message: ((event: { data: unknown }) => void)[]; close: (() => void)[] } = {
        message: [],
        close: [],
    };

    send(data: string): void {
        queueMicrotask(() => this.peer?.listeners.message.forEach(listener => listener({ data })));
    }

    close(): void {
        for (const end of [this, this.peer]) {
            end?.listeners.close.forEach(listener => listener());
        }
    }

    addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
    addEventListener(type: 'close', listener: () => void): void;
    addEventListener(type: 'message' | 'close', listener: (event: { data: unknown }) => void): void {
        if (type === 'message') {
            this.listeners.message.push(listener);
        } else {
            this.listeners.close.push(() => listener({ data: undefined }));
        }
    }
}

function makeScriptedProvider(
    script: (request: InferenceRequest, call: number) => AsyncGenerator<InferenceEvent>,
): { provider: InferenceProvider; calls: InferenceRequest[] } {
    const calls: InferenceRequest[] = [];
    const provider: InferenceProvider = {
        id: 'scripted',
        streamChat(request) {
            calls.push(request);
            return script(request, calls.length);
        },
    };
    return { provider, calls };
}

/** A stand-in for the Agent SDK's `query` that answers each user message with `turn`. */
function makeFakeClaude(turn: (message: SDKUserMessage, options: Options) => AsyncGenerator<SDKMessage>) {
    const options: Options[] = [];
    const received: SDKUserMessage[] = [];
    const setModel = vi.fn(async () => {});
    const stopTask = vi.fn(async () => {});
    return {
        options,
        received,
        setModel,
        stopTask,
        query(params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }): ClaudeQuery {
            options.push(params.options ?? {});
            return {
                async *[Symbol.asyncIterator]() {
                    for await (const message of params.prompt) {
                        received.push(message);
                        yield* turn(message, params.options ?? {});
                    }
                },
                interrupt: async () => undefined,
                setModel,
                applyFlagSettings: async () => {},
                initializationResult: () => Promise.reject(new Error('not used')),
                stopTask,
                close: () => {},
            };
        },
    };
}

async function callMcpTool(options: Options, name: string, args: Record<string, unknown>): Promise<string> {
    const config = options.mcpServers?.arc;
    const server = config && 'instance' in config ? config.instance as McpServer : undefined;
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    await server!.connect(serverEnd);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientEnd);
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual([name]);
    const result = await client.callTool({ name, arguments: args });
    await client.close();
    return (result.content as { text: string }[])[0].text;
}

function sdk(message: object): SDKMessage {
    return message as SDKMessage;
}

/** A stand-in for `codex app-server`. Set `onTurn` to script each turn. */
function makeFakeCodex() {
    let lineListener: (line: string) => void = () => {};
    let nextId = 1000;
    const replies = new Map<number, (result: unknown) => void>();
    const requests: { method: string; params: Record<string, unknown> }[] = [];
    const fake = {
        requests,
        onTurn: async () => {},
        transport: {
            send(line: string) {
                const message = JSON.parse(line);
                if (message.method) {
                    requests.push(message);
                    if (message.id !== undefined) {
                        queueMicrotask(() => respond(message.id, message.method));
                    }
                } else {
                    replies.get(message.id)?.(message.result);
                }
            },
            onLine(listener: (line: string) => void) {
                lineListener = listener;
            },
            onClose() {},
            close() {},
        } satisfies CodexTransport,
        notify(method: string, params: Record<string, unknown>) {
            emit({ method, params: { threadId: 'thread1', turnId: 'turn1', ...params } });
        },
        ask(method: string, params: Record<string, unknown>): Promise<unknown> {
            const id = nextId++;
            emit({ id, method, params: { threadId: 'thread1', turnId: 'turn1', ...params } });
            return new Promise(resolve => replies.set(id, resolve));
        },
    };
    return fake;

    function respond(id: number, method: string): void {
        const results: Record<string, unknown> = {
            'initialize': {},
            'model/list': { data: [{
                model: 'gpt-luna', displayName: 'Luna', hidden: false, isDefault: true,
                supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
            }] },
            'thread/start': { thread: { id: 'thread1' } },
            'turn/start': { turn: { id: 'turn1' } },
        };
        emit({ id, result: results[method] ?? {} });
        if (method === 'turn/start') {
            void fake.onTurn();
        }
    }

    function emit(message: object): void {
        queueMicrotask(() => lineListener(JSON.stringify(message)));
    }
}
