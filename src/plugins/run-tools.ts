import type { ToolCallResult, ToolDefinition, ToolExecutionContext, WorkspaceTools } from '../types.js';
import { applyEdit } from './workspace-helpers.js';

/** A language that the `run` tool runs code in. The tool takes the code in an argument named after
 *  the language (e.g. `js`), so a host can add one (e.g. `py`) next to a workspace's own. */
export interface RunLanguage {
    /** Describes the language and where its code runs, for the tool's schema. */
    description: string;
    /** Executes source code for one tool call. */
    run(code: string, options: RunCodeOptions, ctx: ToolExecutionContext): Promise<ToolCallResult>;
}

/** Options of one `run` call. */
export interface RunCodeOptions {
    /** Execution timeout in milliseconds; when omitted, the runner chooses its default. */
    timeoutMs?: number;
}

/** Makes the `run` tool, which runs code in one of `languages`, keyed by the name of the argument
 *  that carries the code. */
export function makeRunTool(languages: Readonly<Record<string, RunLanguage>>): ToolDefinition {
    const names = Object.keys(languages);
    const usage = `Pass the code in exactly one of: ${names.join(', ')}.`;
    const properties: Record<string, unknown> = {};
    for (const name of names) {
        properties[name] = { type: 'string', description: languages[name].description };
    }
    properties.timeout_ms = { type: 'number', description: 'Optional timeout in milliseconds.' };
    return {
        name: 'run',
        description: `Runs code. ${usage}`,
        parameters: { type: 'object', properties },
        async execute(args, ctx) {
            const given = names.filter(name => typeof args[name] === 'string');
            const code = given.length === 1 ? String(args[given[0]]) : '';
            if (!code.trim()) {
                return { ok: false, text: given.length === 1 ? 'The code is empty.' : usage };
            }
            const timeout = args.timeout_ms;
            const isTimeout = typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0;
            return languages[given[0]].run(code, { timeoutMs: isTimeout ? timeout : undefined }, ctx);
        },
    };
}

/** Makes the `write` and `edit` tools, which change files in `workspace` with literal text. They
 *  take text in flat string arguments, which some models' tool-call formats send without escaping. */
export function makeFileTools(workspace: WorkspaceTools): ToolDefinition[] {
    return [
        {
            name: 'write',
            description: 'Creates or replaces the file `path` with `content`.',
            parameters: {
                type: 'object',
                properties: { path: { type: 'string' }, content: { type: 'string' } },
                required: ['path', 'content'],
            },
            execute: (args, ctx) => changeFile(args, ctx, ['content'], path => ({
                content: String(args.content),
                done: `wrote ${path}`,
            })),
        },
        {
            name: 'edit',
            description: 'Replaces `old` with `new` in the file `path`. `old` must occur exactly once unless `all` '
                + 'is true.',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string' },
                    old: { type: 'string' },
                    new: { type: 'string' },
                    all: { type: 'boolean' },
                },
                required: ['path', 'old', 'new'],
            },
            execute: (args, ctx) => changeFile(args, ctx, ['old', 'new'], async (path, workingFolder) => {
                const file = (await workspace.readFiles([path], workingFolder))[path];
                if (!file || file.error) {
                    throw new Error(file?.error ?? 'not found');
                }
                if (file.encoding === 'base64') {
                    throw new Error('binary');
                }
                const edited = applyEdit(file.content, String(args.old), String(args.new), args.all === true);
                const count = `${edited.count} replacement${edited.count === 1 ? '' : 's'}`;
                return { content: edited.text, done: `edited ${path} (${count})` };
            }),
        },
    ];

    /** Writes `args.path` with the content that `change` gives, reporting `done` or the error. */
    async function changeFile(
        args: Record<string, unknown>,
        ctx: ToolExecutionContext,
        textArgs: readonly string[],
        change: (path: string, workingFolder?: string) => FileChange | Promise<FileChange>,
    ): Promise<ToolCallResult> {
        const path = typeof args.path === 'string' ? args.path : '';
        if (!path) {
            return { ok: false, text: 'A "path" is required.' };
        }
        const missing = textArgs.find(name => typeof args[name] !== 'string');
        if (missing) {
            return { ok: false, text: `A "${missing}" string is required.` };
        }
        try {
            const { content, done } = await change(path, ctx.workingFolder);
            const written = (await workspace.writeFiles([{ path, content }], ctx.workingFolder))[path];
            if (written?.ok === false) {
                throw new Error(written.error ?? 'not written');
            }
            return { ok: true, text: done };
        } catch (error) {
            return { ok: false, text: `${path}: ${error instanceof Error ? error.message : String(error)}` };
        }
    }
}

/** New content for a file, and what to report once it's written. */
interface FileChange {
    content: string;
    done: string;
}
