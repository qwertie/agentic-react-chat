import { useEffect, useRef, useState } from 'react';
import { SettingTextField, SettingToggle } from 'agentic-react-chat';

import { HOSTED_HARNESSES, type DemoSettings } from '../shared/api.js';

/** Props for `DemoSettingsSection`. */
export interface DemoSettingsSectionProps {
    settings: DemoSettings;
    /** Called with the edited settings when the user leaves the Settings screen or the page. */
    onExit(settings: DemoSettings): void;
}

/** The demo's own settings, shown after the built-in ones. Edits take effect on exit, because
 *  changing the harnesses makes `AgentChat` start a new `ChatController`. */
export function DemoSettingsSection(p: DemoSettingsSectionProps) {
    const [draft, setDraft] = useState(p.settings);
    const latest = useRef({ draft, onExit: p.onExit });
    latest.current = { draft, onExit: p.onExit };
    useEffect(() => {
        const exit = () => {
            // Text fields commit on blur, including when the page closes with a field focused.
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
            latest.current.onExit(latest.current.draft);
        };
        addEventListener('pagehide', exit);
        return () => {
            removeEventListener('pagehide', exit);
            exit();
        };
    }, []);

    return (
        <>
            <h3 className="demo-settings-title">Demo</h3>
            <p className="demo-settings-note">These settings take effect when you leave Settings.</p>
            {draft.apiKind === 'none' && !draft.hostedHarnesses.length && (
                <p className="demo-settings-note" role="status">
                    The chat needs at least one agent. With none selected, it offers Claude Code and Codex.
                </p>
            )}
            {HOSTED_HARNESSES.map(harness => (
                <SettingToggle key={harness.id} label={`Offer ${harness.name}`}
                    checked={draft.hostedHarnesses.includes(harness.id)}
                    onChange={checked => change({
                        hostedHarnesses: HOSTED_HARNESSES.map(item => item.id).filter(id =>
                            id === harness.id ? checked : draft.hostedHarnesses.includes(id)),
                    })} />
            ))}
            <label className="arc-setting">
                <span>Inference API</span>
                <select className="arc-select" value={draft.apiKind}
                    onChange={e => change({ apiKind: e.target.value as DemoSettings['apiKind'] })}>
                    <option value="none">None</option>
                    <option value="openai">OpenAI-compatible (e.g. llama.cpp)</option>
                    <option value="anthropic">Anthropic</option>
                </select>
            </label>
            {draft.apiKind !== 'none' && (
                <>
                    <SettingTextField label="Base URL" type="url" value={draft.apiBaseUrl}
                        hint={!draft.apiBaseUrl && draft.apiKind === 'openai' && 'e.g. http://127.0.0.1:8080/v1'}
                        onCommit={apiBaseUrl => change({ apiBaseUrl })} />
                    <SettingTextField label="API key" type="password" value={draft.apiKey}
                        onCommit={apiKey => change({ apiKey })} />
                    <SettingTextField label="Model" value={draft.apiModel}
                        hint={!draft.apiModel && 'Required: the model to use until you pick another'}
                        onCommit={apiModel => change({ apiModel })} />
                    <SettingToggle label="Let the API agent start subagents (spawn_agent)"
                        checked={draft.apiSubagents} onChange={apiSubagents => change({ apiSubagents })} />
                </>
            )}
        </>
    );

    function change(changes: Partial<DemoSettings>) {
        const next = { ...latest.current.draft, ...changes };
        latest.current.draft = next;
        setDraft(next);
    }
}
