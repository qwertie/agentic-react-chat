import { decodeBase64 } from '../store/encoding.js';
import type {
    FileContextAction,
    ToolCallResult,
    ToolDefinition,
    ToolExecutionContext,
    ToolPlugin,
    WorkspaceTools,
    WorkspaceFileEntry,
    WorkspaceSearchHit,
} from '../types.js';
import { makeFileTools, makeRunTool, type RunCodeOptions, type RunLanguage } from './run-tools.js';
import { makeHelperScript, WORKSPACE_HELPERS_PROMPT } from './workspace-helpers.js';

/** Result returned by a remote Node/desktop script execution endpoint. */
export interface RemoteScriptResult {
    ok: boolean;
    stdout?: string;
    stderr?: string;
    result?: string;
    error?: string;
    ms?: number;
}

/** Input passed to `RemoteWorkspaceTransport.runScript`. */
export interface RemoteScriptInput {
    code: string;
    language?: 'js' | 'ts';
    timeoutMs?: number;
    workingFolder?: string;
    signal?: AbortSignal;
}

/** Custom transport callbacks that override the default HTTP JSON routes under `baseUrl`. */
export interface RemoteWorkspaceTransport {
    listFiles(prefix?: string, workingFolder?: string): Promise<WorkspaceFileEntry[]>;
    readFiles(
        paths: readonly string[],
        workingFolder?: string,
    ): Promise<Record<string, { content: string; encoding?: 'utf8' | 'base64'; error?: string }>>;
    writeFiles(
        files: readonly { path: string; content: string; encoding?: 'utf8' | 'base64' }[],
        workingFolder?: string,
    ): Promise<Record<string, { ok: boolean; error?: string }>>;
    deleteFile?(path: string, workingFolder?: string): Promise<void>;
    downloadFile?(path: string, workingFolder?: string): Promise<Blob>;
    searchWorkspace?(query: string, workingFolder?: string): Promise<WorkspaceSearchHit[]>;
    resolveHtmlPreview?(path: string, workingFolder?: string): Promise<{ html?: string; url?: string; error?: string }>;
    getBranch?(workingFolder?: string): Promise<string | undefined>;
    runScript?(input: RemoteScriptInput): Promise<RemoteScriptResult>;
}

/** Configuration options for `makeRemoteWorkspacePlugin`. */
export interface RemoteWorkspaceOptions {
    /** Base URL for default JSON HTTP workspace routes (e.g. `http://127.0.0.1:8080/workspace`). */
    baseUrl?: string;
    /** Dynamic header provider attached to every HTTP request (e.g. API key / auth token). */
    headers?: () => Record<string, string>;
    /** Custom `fetch` implementation (defaults to `globalThis.fetch`). */
    fetch?: typeof fetch;
    /** Optional per-operation callbacks that take precedence over `baseUrl` HTTP calls. */
    transport?: Partial<RemoteWorkspaceTransport>;
    /** Optional OS folder picker callback (e.g. Tauri dialog) for choosing a working folder. */
    pickFolder?: (current?: string) => Promise<string | undefined>;
    /** Host-provided context menu actions for workspace files. */
    fileContextActions?: readonly FileContextAction[];
    /** Whether the `run` tool runs JavaScript (`js`) in Node with the workspace helpers (default:
     *  true). Without it (and without `runLanguages`), only `write` and `edit` are available. */
    enableJsRunner?: boolean;
    /** Whether `run` also takes TypeScript (`ts`), which needs Node 22.13 or later (default: true). */
    allowTypeScript?: boolean;
    /** More languages for the `run` tool (e.g. `py`), replacing built-in ones of the same name. */
    runLanguages?: Readonly<Record<string, RunLanguage>>;
}

/** Creates a folder-backed workspace `ToolPlugin` delegating to custom callbacks or HTTP routes. */
export function makeRemoteWorkspacePlugin(options: RemoteWorkspaceOptions): ToolPlugin {
    const enableJsRunner = options.enableJsRunner ?? true;
    const workspace = makeRemoteWorkspaceTools(options);
    const languages: Record<string, RunLanguage> = {};
    if (enableJsRunner) {
        languages.js = makeNodeLanguage(options, false);
        if (options.allowTypeScript ?? true) {
            languages.ts = makeNodeLanguage(options, true);
        }
    }
    const helperLanguages = Object.keys(languages).filter(name => !Object.hasOwn(options.runLanguages ?? {}, name));
    Object.assign(languages, options.runLanguages);
    const tools: ToolDefinition[] = makeFileTools(workspace);
    if (Object.keys(languages).length > 0) {
        tools.push(makeRunTool(languages));
    }
    return {
        id: 'remote-workspace',
        tools,
        workspace,
        systemPromptFragment: helperLanguages.length > 0
            ? `For \`run\` with ${helperLanguages.map(name => `\`${name}\``).join(' or ')}:\n`
                + `${WORKSPACE_HELPERS_PROMPT}\nIn Node, \`fs\` is node:fs, and \`import\` works as in a `
                + 'module in the working folder (also for its .ts files).'
            : 'Use the `write` and `edit` tools to change files in the working folder.',
    };
}

/** Makes the workspace of a `makeRemoteWorkspacePlugin` with the same options. */
export function makeRemoteWorkspaceTools(options: RemoteWorkspaceOptions): WorkspaceTools {
    const transport = options.transport;

    return {
        mode: 'folder',
        supportsFolders: true,
        fileContextActions: options.fileContextActions,
        pickFolder: options.pickFolder,

        listFiles: (prefix, workingFolder) => {
            if (transport?.listFiles) {
                return transport.listFiles(prefix, workingFolder);
            }
            return postJson<WorkspaceFileEntry[]>(options, '/list-files', { prefix, workingFolder });
        },

        readFiles: (paths, workingFolder) => {
            if (transport?.readFiles) {
                return transport.readFiles(paths, workingFolder);
            }
            return postJson<Record<string, { content: string; encoding?: 'utf8' | 'base64'; error?: string }>>(
                options,
                '/read-files',
                { paths, workingFolder },
            );
        },

        writeFiles: (files, workingFolder) => {
            if (transport?.writeFiles) {
                return transport.writeFiles(files, workingFolder);
            }
            return postJson<Record<string, { ok: boolean; error?: string }>>(
                options,
                '/write-files',
                { files, workingFolder },
            );
        },

        deleteFile: async (path, workingFolder) => {
            if (transport?.deleteFile) {
                await transport.deleteFile(path, workingFolder);
                return;
            }
            await postRequest(options, '/delete-file', { path, workingFolder });
        },

        downloadFile: async (path, workingFolder) => {
            if (transport?.downloadFile) {
                return transport.downloadFile(path, workingFolder);
            }
            if (transport?.readFiles) {
                const file = await readFile(path, workingFolder);
                return new Blob([file.encoding === 'base64' ? decodeBase64(file.content) : file.content]);
            }
            const url = buildFileRouteUrl(options.baseUrl, path, workingFolder);
            const fetchImpl = options.fetch ?? globalThis.fetch;
            const res = await fetchImpl(url, {
                method: 'GET',
                headers: options.headers?.(),
            });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status} downloading ${path}`);
            }
            return res.blob();
        },

        searchWorkspace: (query, workingFolder) => {
            if (transport?.searchWorkspace) {
                return transport.searchWorkspace(query, workingFolder);
            }
            return postJson<WorkspaceSearchHit[]>(options, '/search', { query, workingFolder });
        },

        resolveHtmlPreview: async (path, workingFolder) => {
            if (transport?.resolveHtmlPreview) {
                return transport.resolveHtmlPreview(path, workingFolder);
            }
            if (transport?.readFiles) {
                return { html: (await readFile(path, workingFolder)).content };
            }
            return { url: buildFileRouteUrl(options.baseUrl, path, workingFolder) };
        },

        getBranch: async workingFolder => {
            if (transport?.getBranch) {
                return transport.getBranch(workingFolder);
            }
            return (await postJson<{ branch?: string }>(options, '/branch', { workingFolder })).branch;
        },
    };

    async function readFile(path: string, workingFolder?: string) {
        const file = (await transport?.readFiles?.([path], workingFolder))?.[path];
        if (!file || file.error) {
            throw new Error(file?.error ?? `File not found: ${path}`);
        }
        return file;
    }
}

/** Runs JavaScript, or TypeScript if `typescript`, in Node with the workspace helpers. The script
 *  strips TypeScript's types itself, so it always goes to the server as JavaScript. */
function makeNodeLanguage(options: RemoteWorkspaceOptions, typescript: boolean): RunLanguage {
    const name = typescript ? 'TypeScript' : 'JavaScript';
    return {
        description: `${name} to run in Node in the working folder, with the workspace helpers.`,
        run: (code, runOptions, ctx) => executeRemoteScript(
            makeHelperScript(code, 'node', typescript), runOptions, ctx, options,
        ),
    };
}

async function executeRemoteScript(
    code: string,
    { timeoutMs }: RunCodeOptions,
    ctx: ToolExecutionContext,
    options: RemoteWorkspaceOptions,
): Promise<ToolCallResult> {
    const language = 'js';
    const started = Date.now();
    const input: RemoteScriptInput = {
        code,
        language,
        timeoutMs,
        workingFolder: ctx.workingFolder,
        signal: ctx.signal,
    };

    try {
        const res = options.transport?.runScript
            ? await options.transport.runScript(input)
            : await postJson<RemoteScriptResult>(
                options,
                '/run-script',
                {
                    code,
                    language,
                    timeoutMs,
                    workingFolder: ctx.workingFolder,
                },
                ctx.signal,
            );

        return formatRemoteScriptResult(res, Date.now() - started);
    } catch (err) {
        return {
            ok: false,
            text: `Error: ${formatError(err)}`,
            ms: Date.now() - started,
        };
    }
}

function formatRemoteScriptResult(res: RemoteScriptResult, elapsedMs: number): ToolCallResult {
    const parts: string[] = [];
    if (res.stdout) {
        parts.push(res.stdout);
    }
    if (res.stderr) {
        parts.push(`[stderr]\n${res.stderr}`);
    }
    if (res.result !== undefined && res.result !== '') {
        parts.push(parts.length > 0 ? `=> ${res.result}` : res.result);
    }
    if (res.error) {
        parts.push(`Error: ${res.error}`);
    }
    return {
        ok: res.ok,
        text: parts.join('\n') || (res.ok ? '(no output)' : 'Script failed.'),
        ms: res.ms ?? elapsedMs,
    };
}

async function postRequest(
    options: RemoteWorkspaceOptions,
    route: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
): Promise<Response> {
    const url = buildRouteUrl(options.baseUrl, route);
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...options.headers?.(),
    };
    const res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} from ${route}${errText ? `: ${errText}` : ''}`);
    }
    return res;
}

async function postJson<T>(
    options: RemoteWorkspaceOptions,
    route: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
): Promise<T> {
    const res = await postRequest(options, route, body, signal);
    return (await res.json()) as T;
}

function buildRouteUrl(baseUrl: string | undefined, route: string): string {
    if (!baseUrl) {
        throw new Error(`Remote workspace requires either "baseUrl" or a custom transport for ${route}.`);
    }
    return `${baseUrl.replace(/\/+$/, '')}${route}`;
}

function buildFileRouteUrl(baseUrl: string | undefined, path: string, workingFolder?: string): string {
    const base = buildRouteUrl(baseUrl, '/file');
    const params = new URLSearchParams();
    if (workingFolder) {
        params.set('folder', workingFolder);
    }
    params.set('path', path);
    return `${base}?${params.toString()}`;
}

function formatError(err: unknown): string {
    if (err instanceof Error) {
        return err.message;
    }
    return String(err);
}
