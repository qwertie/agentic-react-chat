import { describe, expect, it } from 'vitest';

import { finishRunningParts, recordAgentEvent, recordPart } from '../core/turn-recording.js';
import { makeApiHarness } from '../harnesses/api-harness.js';
import { getTextOffsets, getToolCalls, getTurnReasoning, getTurnText, mapToolCalls } from '../turns.js';
import type { AgentEvent, ChatTurn, ProviderMessage, ToolExecutionContext } from '../types.js';
import { makeTextTurn } from './turn-helpers.js';

describe('recordAgentEvent', () => {
    it('extends the last part while its kind of text streams, and starts another for a new step', () => {
        const turn = record([
            { kind: 'reasoning', text: 'Hm' }, { kind: 'reasoning', text: 'm' }, { kind: 'content', text: 'Let me ' },
            { kind: 'content', text: 'look.' }, { kind: 'content', text: '' },
        ]);
        recordAgentEvent(turn, { kind: 'content', text: 'Found it.' }, true);
        expect(turn.parts).toMatchObject([
            { kind: 'reasoning', text: 'Hmm' },
            { kind: 'text', text: 'Let me look.' },
            { kind: 'text', text: 'Found it.' },
        ]);
        expect(getTurnText(turn)).toBe('Let me look.\n\nFound it.');
        expect(getTurnReasoning(turn)).toBe('Hmm');
        const text = getTurnText(turn);
        expect(getTextOffsets(turn.parts).slice(1).map(offset => text.slice(offset, offset + 3)))
            .toEqual(['Let', 'Fou']);
    });

    it('puts results on their calls and withdraws discarded calls, replacing only parts that change', () => {
        const turn = record([
            { kind: 'tool_start', id: 'a', name: 'look', arguments: {} },
            { kind: 'tool_start', id: 'b', name: 'look', arguments: {} },
            { kind: 'tool_start', id: 'c', name: 'look', arguments: {} },
        ]);
        const before = turn.parts;
        recordAgentEvent(turn, { kind: 'tool_end', id: 'b', result: { ok: true, text: 'B' } });
        recordAgentEvent(turn, { kind: 'tool_discard', id: 'c' });
        expect(getToolCalls(turn)).toMatchObject([{ id: 'a', running: true }, { id: 'b', result: { text: 'B' } }]);
        expect(turn.parts[0]).toBe(before[0]);
        expect(mapToolCalls(turn.parts, call => call)).toBe(turn.parts);
        expect(before).toHaveLength(3);
    });

    it('accumulates tool_delta args, replaces in place on tool_start, and strips unfinished deltas on finish', () => {
        const turn = record([
            { kind: 'tool_delta', id: 'w1', name: 'write', argumentsDelta: '{"path":"a.txt",' },
            { kind: 'tool_delta', id: 'w1', argumentsDelta: '"content":"hi"}' },
            { kind: 'tool_delta', id: 'w2', name: 'edit', argumentsDelta: '{"path":' },
        ]);
        const startedAt = turn.parts[0].at;
        expect(getToolCalls(turn)).toEqual([
            { id: 'w1', name: 'write', arguments: {}, streamingArgs: '{"path":"a.txt","content":"hi"}' },
            { id: 'w2', name: 'edit', arguments: {}, streamingArgs: '{"path":' },
        ]);

        recordAgentEvent(turn, { kind: 'tool_start', id: 'w1', name: 'write', arguments: { path: 'a.txt', content: 'hi' } });
        expect(turn.parts[0].at).toBe(startedAt);
        expect(getToolCalls(turn)[0]).toEqual({
            id: 'w1', name: 'write', arguments: { path: 'a.txt', content: 'hi' }, running: true,
        });

        finishRunningParts(turn);
        expect(getToolCalls(turn)).toEqual([{
            id: 'w1', name: 'write', arguments: { path: 'a.txt', content: 'hi' }, running: false,
            result: { ok: false, text: 'Ended without a result.' },
        }]);

        // A later tool call with a repeated fallback id appends instead of overwriting an earlier call
        recordAgentEvent(turn, { kind: 'tool_delta', id: 'w1', name: 'write', argumentsDelta: '{"path":"b.txt"}' });
        expect(getToolCalls(turn)).toHaveLength(2);
        expect(getToolCalls(turn)[1]).toMatchObject({ id: 'w1', streamingArgs: '{"path":"b.txt"}' });
    });
});

describe('makeApiHarness', () => {
    it('sends a saved turn to the model in the order it happened', async () => {
        const turn = record([
            { kind: 'content', text: 'Looking.' },
            { kind: 'tool_start', id: 'a', name: 'look', arguments: { at: 1 } },
            { kind: 'tool_end', id: 'a', result: { ok: true, text: 'A' } },
        ]);
        recordPart(turn, { kind: 'html-link', link: { id: 'l', path: 'a.html', workspaceMode: 'browser' } });
        recordAgentEvent(turn, { kind: 'reasoning', text: 'So' }, true);
        recordAgentEvent(turn, { kind: 'content', text: 'Done.' });

        const user = makeTextTurn('user', 'Go');
        expect(await getSentMessages([user, turn, makeTextTurn('user', 'More')])).toMatchObject([
            { role: 'user', content: 'Go' },
            { role: 'assistant', content: 'Looking.', toolCalls: [{ id: 'a', name: 'look', arguments: { at: 1 } }] },
            { role: 'tool', toolCallId: 'a', content: 'A' },
            { role: 'assistant', content: 'Done.', reasoning: 'So' },
            { role: 'user', content: 'More' },
        ]);
        // Another harness's reasoning is left out
        const sent = await getSentMessages([user, { ...turn, harness: 'other' }]);
        expect(sent.at(-1)).toEqual({ role: 'assistant', content: 'Done.' });
    });

    it('starts from the summary of the last compaction that has one', async () => {
        const turn = record([
            { kind: 'content', text: 'Old' }, { kind: 'compaction', summary: 'They said hi' },
            { kind: 'content', text: 'New' }, { kind: 'compaction' }, { kind: 'content', text: 'Newer' },
        ]);
        expect(await getSentMessages([makeTextTurn('user', 'Hi'), turn, makeTextTurn('user', 'More')])).toMatchObject([
            { role: 'user', content: 'Hi' },
            { role: 'user', content: expect.stringMatching(/They said hi$/) },
            { role: 'assistant', content: 'New\n\nNewer' },
            { role: 'user', content: 'More' },
        ]);
    });

    it('discards half-streamed tool calls when a stream errors or is aborted', async () => {
        const runWith = async (mode: 'abort' | 'error') => {
            const controller = new AbortController();
            const harness = makeApiHarness({
                id: 'test',
                async *streamChat() {
                    yield { kind: 'tool_delta', id: 'w1', name: 'write', argumentsDelta: '{"path":"a.html"}' };
                    if (mode === 'abort') {
                        controller.abort();
                        yield { kind: 'done', finish: 'cancel', metrics: {} };
                    } else {
                        throw new Error('stream dropped');
                    }
                },
            });
            const session = harness.openSession({ threadId: 't', systemPrompt: '', tools: [] });
            const context = { threadId: 't', turnId: 'new', signal: controller.signal } as ToolExecutionContext;
            const events: AgentEvent[] = [];
            try {
                for await (const event of session.run({ history: [makeTextTurn('user', 'Go')], context })) {
                    events.push(event);
                }
            } catch {
                // Expected for the error case
            }
            return events;
        };
        expect(await runWith('abort')).toContainEqual({ kind: 'tool_discard', id: 'w1' });
        expect(await runWith('error')).toContainEqual({ kind: 'tool_discard', id: 'w1' });
    });

    async function getSentMessages(history: readonly ChatTurn[]) {
        let sent: readonly ProviderMessage[] = [];
        const harness = makeApiHarness({
            id: 'test',
            async *streamChat(request) {
                sent = request.messages;
                yield { kind: 'done', finish: 'stop', metrics: {} };
            },
        });
        const session = harness.openSession({ threadId: 't', systemPrompt: '', tools: [] });
        const context = { threadId: 't', turnId: 'new', signal: new AbortController().signal } as ToolExecutionContext;
        for await (const _event of session.run({ history, context })) {
            // Only the request matters
        }
        return sent;
    }
});

function record(events: readonly AgentEvent[]): ChatTurn {
    const turn: ChatTurn = { id: 't1', role: 'assistant', parts: [], createdAt: 0 };
    for (const event of events) {
        recordAgentEvent(turn, event);
    }
    return turn;
}
