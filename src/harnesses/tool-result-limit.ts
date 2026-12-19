import type { ProviderMessage, ToolCallResult, TurnMetrics } from '../types.js';

/** Most tokens a tool result may take, however big the context window, so that a bigger window
 *  doesn't fill faster (Claude Code limits the results of MCP tools to the same). */
export const MAX_TOOL_RESULT_TOKENS = 25_000;
/** Most of a smaller context window that one tool result may take. */
const MAX_CONTEXT_SHARE = 1 / 8;
/** Room kept for the model's next response when the request doesn't set `maxTokens`. */
const DEFAULT_RESPONSE_TOKENS = 4096;
/** Most of the context window kept for the model's next response, so that a `maxTokens` as big as
 *  the window can't squeeze every tool result to nothing. */
const MAX_RESPONSE_SHARE = 1 / 2;
/** Approximate text density; the actual count depends on the model's tokenizer and the text. */
const CHARS_PER_TOKEN = 3;
/** About what a picture costs (Anthropic: about 1600 tokens for 1092×1092 pixels). */
const PICTURE_TOKENS = 1600;
/** The part of a shortened text kept from its start; the rest comes from its end. */
const HEAD_SHARE = 2 / 3;

/** How big a tool result may be (see `limitToolResult`). */
export interface ToolResultBudget {
    /** Most tokens the result may take, by `estimateTokens`. */
    maxTokens: number;
    /** Set when the space left in the context window is what limits the result. */
    contextTokensLeft?: number;
}

/** The budget of a tool result when nothing is known about the context window. */
export const DEFAULT_TOOL_RESULT_BUDGET: ToolResultBudget = { maxTokens: MAX_TOOL_RESULT_TOKENS };

/** Gets the budget of each of the next `resultCount` tool results, so that together they fit in a
 *  context window of `maxContext` tokens (if known) that has `usedTokens` in it, leaving room for a
 *  response of up to `responseTokens` (at most half the window). No result may take more than
 *  `MAX_TOOL_RESULT_TOKENS` or an eighth of the window. */
export function getToolResultBudget(
    maxContext: number | undefined,
    usedTokens: number,
    responseTokens: number | undefined,
    resultCount = 1,
): ToolResultBudget {
    if (!maxContext) {
        return DEFAULT_TOOL_RESULT_BUDGET;
    }
    const response = Math.min(responseTokens ?? DEFAULT_RESPONSE_TOKENS, maxContext * MAX_RESPONSE_SHARE);
    const left = Math.max(0, Math.floor(maxContext - usedTokens - response));
    const share = Math.floor(Math.min(MAX_TOOL_RESULT_TOKENS, maxContext * MAX_CONTEXT_SHARE));
    const fair = Math.floor(left / Math.max(1, resultCount));
    return fair < share ? { maxTokens: fair, contextTokensLeft: left } : { maxTokens: share };
}

/** Shortens `result` to fit `budget`, keeping the start and end of its text and its first pictures,
 *  and says in the text what it left out and how to see it. */
export function limitToolResult(result: ToolCallResult, budget: ToolResultBudget): ToolCallResult {
    const maxTokens = Math.max(0, Math.floor(budget.maxTokens));
    if (estimateResultTokens(result) <= maxTokens) {
        return result;
    }
    const pictures = result.pictures ?? [];
    const keptPictures = pictures.slice(0, Math.floor(maxTokens / 2 / PICTURE_TOKENS));
    const maxChars = (maxTokens - keptPictures.length * PICTURE_TOKENS) * CHARS_PER_TOKEN;
    const omission = { pictures: pictures.length - keptPictures.length, budget };
    return {
        ...result,
        text: elideMiddle(result.text, maxChars, omission),
        pictures: keptPictures.length > 0 ? keptPictures : undefined,
        truncated: true,
    };
}

/** Gets the tokens in context after the response that `metrics` measured, if known. */
export function getContextTokens(metrics: TurnMetrics): number | undefined {
    if (metrics.contextTokens !== undefined) {
        return metrics.contextTokens;
    }
    const hasTokens = metrics.promptTokens !== undefined || metrics.outputTokens !== undefined;
    return hasTokens ? (metrics.promptTokens ?? 0) + (metrics.outputTokens ?? 0) : undefined;
}

/** Approximates the tokens of `text` at three characters per token. */
export function estimateTokens(text: string): number {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Estimates the tokens that `messages` add to a context window. */
export function estimateMessageTokens(messages: readonly ProviderMessage[]): number {
    let tokens = 0;
    for (const message of messages) {
        const toolCalls = message.toolCalls ? JSON.stringify(message.toolCalls) : '';
        tokens += estimateResultTokens({ text: message.content + (message.reasoning ?? '') + toolCalls,
            pictures: message.pictures });
    }
    return tokens;
}

function estimateResultTokens({ text, pictures }: Pick<ToolCallResult, 'text' | 'pictures'>): number {
    return estimateTokens(text) + (pictures?.length ?? 0) * PICTURE_TOKENS;
}

/** Details for the notice inserted into a shortened tool result. */
interface Omission {
    pictures: number;
    budget: ToolResultBudget;
}

/** Cuts the middle out of `text` if needed to fit `maxChars` along with a notice of what was cut. */
function elideMiddle(text: string, maxChars: number, omission: Omission): string {
    const pictureNotice = describeOmission(0, text.length, omission);
    if (text.length + pictureNotice.length + 1 <= maxChars) {
        return joinParts([text, pictureNotice]);
    }
    const notice = describeOmission(text.length, text.length, omission);
    if (notice.length > maxChars) {
        const brief = '[Tool result omitted]';
        return brief.length <= maxChars ? brief : '';
    }
    const room = maxChars - notice.length - 2;
    const head = text.slice(0, findHeadEnd(text, Math.max(0, Math.floor(room * HEAD_SHARE))));
    const tailSize = Math.max(0, room - head.length);
    const tail = tailSize > 0 ? text.slice(findTailStart(text, text.length - tailSize)) : '';
    return joinParts([head, describeOmission(text.length - head.length - tail.length, text.length, omission), tail]);
}

function describeOmission(chars: number, totalChars: number, { pictures, budget }: Omission): string {
    const parts = [
        ...chars > 0 ? [`${chars} of ${totalChars} characters`] : [],
        ...pictures > 0 ? [`${pictures} ${pictures === 1 ? 'picture' : 'pictures'}`] : [],
    ];
    const left = budget.contextTokensLeft;
    const why = left === undefined
        ? 'to keep your context window from filling up. To see what was left out, ask for less at a time '
            + '(e.g. a smaller range, a filter or a summary).'
        : `because your context window is nearly full (about ${left} tokens left). Finish up soon.`;
    return `[${parts.join(' and ')} omitted here ${why}]`;
}

function joinParts(parts: string[]): string {
    return parts.filter(part => part.length > 0).join('\n');
}

/** Moves a cut at `end` back to the end of a line if one is near, but keeps the newline out. */
function findHeadEnd(text: string, end: number): number {
    const newline = text.lastIndexOf('\n', end);
    return newline >= 0 && newline >= end * 0.9 ? newline : end;
}

/** Moves a cut at `start` forward to the start of a line if one is near. */
function findTailStart(text: string, start: number): number {
    const newline = text.indexOf('\n', start);
    return newline >= 0 && newline < start + (text.length - start) * 0.1 ? newline + 1 : start;
}
