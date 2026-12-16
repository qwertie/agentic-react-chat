// Types and constants that both the demo server and the demo page use. Keep code out of here.

/** Paths of the demo server's API. */
export const API_PATHS = {
    /** POST: a `ThreadStoreRequest` (`makeRemoteStore`). */
    threads: '/api/threads',
    /** GET and PUT: the page's `DemoSettings`. */
    settings: '/api/settings',
    /** WebSocket of the harness host (`makeRemoteHarnesses`). */
    harnesses: '/api/harnesses',
    /** Base of the remote workspace routes (`makeRemoteWorkspacePlugin`'s `baseUrl`). */
    workspace: '/api/agent',
} as const;

/** The harnesses that the demo server hosts, by id. */
export const HOSTED_HARNESSES = [
    { id: 'claude-code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
] as const;

/** Settings of the demo page, which the server keeps in `settings.json` in its data folder. */
export interface DemoSettings {
    /** Inference API offered besides the hosted harnesses (`none`: no API harness). */
    apiKind: 'none' | 'openai' | 'anthropic';
    /** e.g. `http://127.0.0.1:8080/v1` for llama.cpp's OpenAI-compatible API. */
    apiBaseUrl: string;
    apiKey: string;
    apiModel: string;
    /** Whether the API harness offers the `spawn_agent` tool. */
    apiSubagents: boolean;
    /** Ids of the hosted harnesses that the page offers. */
    hostedHarnesses: string[];
}

export const DEFAULT_SETTINGS: DemoSettings = {
    apiKind: 'none',
    apiBaseUrl: '',
    apiKey: '',
    apiModel: '',
    apiSubagents: true,
    hostedHarnesses: HOSTED_HARNESSES.map(harness => harness.id),
};
