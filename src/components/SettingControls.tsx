import React, { useEffect, useState, type ReactNode } from 'react';

/** A labeled checkbox styled like the built-in settings of `SettingsView`. */
export function SettingToggle(p: { label: ReactNode; checked: boolean; onChange(checked: boolean): void }) {
    return (
        <label className="arc-setting">
            <input type="checkbox" checked={p.checked} onChange={e => p.onChange(e.target.checked)} />
            <span>{p.label}</span>
        </label>
    );
}

/** Props for `SettingTextField`. */
export interface SettingTextFieldProps {
    label: ReactNode;
    value: string;
    /** The input's `type` (default: `text`); `password` hides what is typed, e.g. an API key. */
    type?: 'text' | 'password' | 'url';
    /** Shown under the field, e.g. to point out a mistake. */
    hint?: ReactNode;
    /** Called with the text when the field loses focus or the user presses Enter. */
    onCommit(value: string): void;
}

/** A labeled text field styled like the built-in settings of `SettingsView`. */
export function SettingTextField(p: SettingTextFieldProps) {
    const [draft, setDraft] = useState(p.value);
    useEffect(() => setDraft(p.value), [p.value]);
    return (
        <label className="arc-setting arc-setting-text">
            <span>{p.label}</span>
            <input
                type={p.type ?? 'text'}
                className="arc-setting-input"
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onBlur={() => p.onCommit(draft)}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        p.onCommit(draft);
                    }
                }}
            />
            {p.hint && <span className="arc-setting-hint">{p.hint}</span>}
        </label>
    );
}
