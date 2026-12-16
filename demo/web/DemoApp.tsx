import { useMemo, useState } from 'react';
import {
    AgentChat, autoTheme, makeAnthropicProvider, makeApiHarness, makeHtmlPreviewPlugin, makeOpenAIProvider,
    makeQuestionPlugin, makeRemoteHarnesses, makeRemoteStore, makeRemoteWorkspacePlugin,
    type AgentHarness, type InferenceProvider,
} from 'agentic-react-chat';

import { API_PATHS, DEFAULT_SETTINGS, HOSTED_HARNESSES, type DemoSettings } from '../shared/api.js';
import { DemoSettingsSection } from './DemoSettingsSection.js';

const store = makeRemoteStore({ url: API_PATHS.threads });
const plugins = [makeRemoteWorkspacePlugin({ baseUrl: API_PATHS.workspace }), makeQuestionPlugin(),
    makeHtmlPreviewPlugin()];

/** The demo page: an `AgentChat` whose harnesses, conversations and working folders are on the
 *  demo server, plus the inference API chosen in the demo's settings. */
export function DemoApp(p: { initialSettings: DemoSettings }) {
    const [settings, setSettings] = useState(p.initialSettings);
    const harnesses = useMemo(() => makeHarnesses(settings), [settings]);
    return (
        <AgentChat
            harnesses={harnesses}
            store={store}
            plugins={plugins}
            theme={autoTheme}
            renderSettings={items => (
                <>
                    {items}
                    <DemoSettingsSection settings={settings} onExit={applySettings} />
                </>
            )}
        />
    );

    function applySettings(next: DemoSettings) {
        if (JSON.stringify(next) !== JSON.stringify(settings)) {
            setSettings(next);
            // keepalive lets the request finish when the user leaves the page
            void fetch(API_PATHS.settings, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(next),
                keepalive: true,
            })
                .then(async res => res.ok || Promise.reject(new Error(await res.text())))
                .catch(error => alert(`Could not save the demo settings. ${error}`));
        }
    }
}

/** Gets the settings saved on the demo server. */
export async function loadSettings(): Promise<DemoSettings> {
    const res = await fetch(API_PATHS.settings);
    return { ...DEFAULT_SETTINGS, ...(res.ok ? await res.json() as Partial<DemoSettings> : {}) };
}

/** Makes the harnesses that `settings` offer: the API harness first, then the hosted ones (all of
 *  them if `settings` offer none, since a chat needs at least one). */
function makeHarnesses(settings: DemoSettings): AgentHarness[] {
    const provider = makeProvider(settings);
    const hosted = HOSTED_HARNESSES.filter(harness => settings.hostedHarnesses.includes(harness.id));
    return [
        ...(provider ? [makeApiHarness(provider, { subagents: settings.apiSubagents })] : []),
        ...makeRemoteHarnesses({
            url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${API_PATHS.harnesses}`,
            harnesses: hosted.length || provider ? hosted : HOSTED_HARNESSES,
        }),
    ];
}

function makeProvider(settings: DemoSettings): InferenceProvider | undefined {
    const common = { apiKey: settings.apiKey || undefined, model: settings.apiModel, models: 'fetch' as const };
    if (settings.apiKind === 'openai') {
        return makeOpenAIProvider({ ...common, baseUrl: settings.apiBaseUrl });
    } else if (settings.apiKind === 'anthropic') {
        return makeAnthropicProvider({
            ...common,
            baseUrl: settings.apiBaseUrl || 'https://api.anthropic.com',
            // Anthropic refuses calls from browsers without this
            headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
        });
    }
    return undefined;
}
