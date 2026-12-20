import { e } from '@holders/core/react';
import { reactive } from 'agentic-react-chat';

import { THEMES, VIEWS, WIDGET_SETS, type DemoSettings } from './demo-settings.js';

/** The controls under the demo's window, which choose how ARC is assembled and styled. */
export const DemoControls = reactive(function DemoControls(p: {
    settings: DemoSettings;
    onChange(change: Partial<DemoSettings>): void;
}) {
    return (
        <div className="demo-controls">
            <p className="demo-controls-title">Customize how it looks and how it works</p>
            {choice('View', VIEWS, 'view')}
            {choice('Widget set', WIDGET_SETS, 'widgets')}
            {choice('Theme', THEMES, 'theme')}
            <div className="demo-controls-checks">
                {check('Allow notes', 'allowNotes')}
                {check('Show menu', 'showMenu')}
                {check('Easter eggs', 'easterEggs')}
            </div>
        </div>
    );

    function choice<K extends 'view' | 'widgets' | 'theme'>(
        label: string, options: readonly { id: DemoSettings[K]; label: string }[], key: K,
    ) {
        return (
            <e.SegmentedControl
                className="demo-segments"
                label={label}
                labelPlacement="none"
                options={options.map(option => option.id)}
                optionLabel={id => options.find(option => option.id === id)?.label}
                value={{ get: () => p.settings[key], set: value => p.onChange({ [key]: value }) }}
            />
        );
    }

    function check(label: string, key: 'allowNotes' | 'showMenu' | 'easterEggs') {
        return (
            <e.CheckBox
                className="demo-check"
                label={label}
                labelAfter
                value={{ get: () => p.settings[key], set: value => p.onChange({ [key]: value }) }}
            />
        );
    }
});
