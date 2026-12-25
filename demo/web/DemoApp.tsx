import { useMemo, useRef, useState } from 'react';
import {
    AgentChat, autoTheme, makeHousekeepingPlugin, makeHtmlPreviewPlugin, makeQuestionPlugin, makeRemoteWorkspacePlugin,
    type RemoteEngine,
} from 'agentic-react-chat';

import { API_PATHS, type DemoSettings } from '../shared/api.js';
import { DemoSettingsNotes, makeDemoSettingsTabs } from './DemoSettingsTabs.js';

/** The demo page: an `AgentChat` whose conversations, agents and working folders are on the demo
 *  server, plus settings of the agents that the server offers. */
export function DemoApp(p: { engine: RemoteEngine; initialSettings: DemoSettings }) {
    const [settings, setSettings] = useState(p.initialSettings);
    // Edits apply when the user leaves Settings (`DemoSettingsNotes`)
    const [draft, setDraft] = useState(settings);
    const latestDraft = useRef(draft);
    // The agents have these plugins on the server; here they show what the plugins did
    const plugins = useMemo(() => [
        makeRemoteWorkspacePlugin({ transport: p.engine.workspace }), makeQuestionPlugin(), makeHtmlPreviewPlugin(),
        makeHousekeepingPlugin(),
    ], [p.engine]);
    return (
        <AgentChat
            engine={p.engine}
            plugins={plugins}
            terminals={p.engine.terminals}
            theme={autoTheme}
            renderSettings={items => (
                <>
                    {items}
                    <DemoSettingsNotes settings={draft} onExit={() => applySettings(latestDraft.current)} />
                </>
            )}
            renderSettingsTabs={tabs => makeDemoSettingsTabs(tabs, { settings: draft, change: changeDraft })}
        />
    );

    function changeDraft(changes: Partial<DemoSettings>) {
        latestDraft.current = { ...latestDraft.current, ...changes };
        setDraft(latestDraft.current);
    }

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
