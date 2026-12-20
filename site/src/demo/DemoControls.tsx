import { e } from '@holders/core/react';
import { reactive } from 'agentic-react-chat';

import { FEATURES, MODES, THEMES, VIEWS, WIDGET_SETS, type DemoSettings, type FeatureId } from './demo-settings.js';

/** The controls under the demo's window, which choose how ARC is assembled and styled. */
export const DemoControls = reactive(function DemoControls(p: {
    settings: DemoSettings;
    onChange(change: Partial<DemoSettings>): void;
}) {
    return (
        <div className="demo-controls">
            <h2 className="demo-controls-title">Customize Look &amp; Feel</h2>
            <div className="demo-controls-widgets">
                {choice('View', VIEWS, 'view')}
                {choice('Widget set', WIDGET_SETS, 'widgets')}
                <div className="demo-controls-row">
                    {choice('Color mode', MODES, 'mode')}
                    <span className="demo-controls-dot" aria-hidden="true">•</span>
                    {choice('Theme', THEMES, 'theme')}
                </div>
                <e.ToggleButtons
                    className="demo-segments demo-features"
                    label="Features"
                    labelPlacement="none"
                    options={FEATURES.map(feature => feature.id)}
                    optionLabel={id => FEATURES.find(feature => feature.id === id)?.label}
                    value={{ get: getFeatures, set: setFeatures }}
                />
            </div>
        </div>
    );

    function choice<K extends 'view' | 'widgets' | 'mode' | 'theme'>(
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

    function getFeatures(): FeatureId[] {
        return FEATURES.filter(feature => p.settings[feature.id]).map(feature => feature.id);
    }

    function setFeatures(ids: readonly FeatureId[]) {
        const changed = FEATURES.filter(feature => p.settings[feature.id] !== ids.includes(feature.id));
        p.onChange(Object.fromEntries(changed.map(feature => [feature.id, ids.includes(feature.id)])));
    }
});
