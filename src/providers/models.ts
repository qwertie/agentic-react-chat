import type { ModelInfo } from '../types.js';

/** `models` option of the built-in providers: models to offer besides the default `model`, or
 *  `'fetch'` to list the server's models. */
export type ProviderModels = readonly (string | ModelInfo)[] | 'fetch';

/** An entry of a server's model list. Servers name the context window differently. */
interface ListedModel {
    id: string;
    /** Anthropic. */
    display_name?: string;
    max_input_tokens?: number | null;
    /** llama.cpp (whose `n_ctx_train` is what the model supports, not what the server allows). */
    meta?: { n_ctx?: number } | null;
    /** vLLM. */
    max_model_len?: number | null;
    /** OpenRouter. */
    context_length?: number | null;
}

/** Lists `options.models` (fetched with `fetchModels` for `'fetch'`), with `options.model` first
 *  if absent and marked as the default. */
export async function listProviderModels(
    options: { model: string; models?: ProviderModels },
    fetchModels: () => Promise<ModelInfo[]>,
): Promise<ModelInfo[]> {
    const listed = options.models === 'fetch'
        ? await fetchModels()
        : (options.models ?? []).map(model => (typeof model === 'string' ? { id: model } : model));
    // Treat a single fetched model as the configured model's alias: llama.cpp accepts any name.
    const only = options.models === 'fetch' && listed.length === 1 ? listed[0] : undefined;
    const models = listed.some(model => model.id === options.model)
        ? listed
        : [{ id: options.model, ...only?.capabilities && { capabilities: only.capabilities } }, ...listed];
    return models.map(model => (model.id === options.model ? { ...model, isDefault: true } : model));
}

/** Fetches the model list at `url`, in OpenAI's or Anthropic's format. */
export async function fetchModelList(
    fetchFn: typeof globalThis.fetch, url: string, init: RequestInit,
): Promise<ModelInfo[]> {
    const { data } = await fetchJson<{ data?: ListedModel[] }>(fetchFn, url, init);
    return (data ?? []).map(model => {
        const maxContext = [model.meta?.n_ctx, model.max_model_len, model.context_length, model.max_input_tokens]
            .find(tokens => Number.isSafeInteger(tokens) && (tokens ?? 0) > 0);
        return { id: model.id, name: model.display_name, ...maxContext && { capabilities: { maxContext } } };
    });
}

/** Fetches JSON from `url`, throwing on an HTTP error status. */
async function fetchJson<T>(fetchFn: typeof globalThis.fetch, url: string, init: RequestInit): Promise<T> {
    const res = await fetchFn(url, init);
    if (!res.ok) {
        throw new Error(`Request to ${url} failed (${res.status}): ${res.statusText}`);
    }
    return await res.json() as T;
}

/** Joins `baseUrl` and `path` with exactly one slash between them. */
export function joinUrl(baseUrl: string, path: string): string {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    return `${cleanBase}${cleanPath}`;
}
