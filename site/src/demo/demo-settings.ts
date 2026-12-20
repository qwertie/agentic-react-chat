import { useState } from 'react';

/** The ways the homepage's demo can assemble ARC. */
export type ViewId = 'default' | 'wizard' | 'service' | 'projects';
/** The @holders widget sets that the demo can render ARC with (see `widget-sets.tsx`). */
export type WidgetSetId = 'html' | 'retro' | '3d';
/** The ARC themes that the demo offers (see `themes.ts`). */
export type ThemeId = 'auto' | 'paper' | 'synthwave';

/** What the controls under the demo's window choose. */
export interface DemoSettings {
    view: ViewId;
    widgets: WidgetSetId;
    theme: ThemeId;
    allowNotes: boolean;
    showMenu: boolean;
    easterEggs: boolean;
}

export const VIEWS: readonly { id: ViewId; label: string }[] = [
    { id: 'default', label: 'Default' },
    { id: 'wizard', label: 'Wizard' },
    { id: 'service', label: 'Customer Service' },
    { id: 'projects', label: 'Projects' },
];

export const WIDGET_SETS: readonly { id: WidgetSetId; label: string }[] = [
    { id: 'html', label: 'HTML widgets' },
    { id: 'retro', label: 'Retro 95' },
    { id: '3d', label: '3D stage' },
];

export const THEMES: readonly { id: ThemeId; label: string }[] = [
    { id: 'auto', label: 'Auto' },
    { id: 'paper', label: 'Paper' },
    { id: 'synthwave', label: 'Synthwave' },
];

const DEFAULT_SETTINGS: DemoSettings = {
    view: 'default', widgets: 'html', theme: 'auto', allowNotes: true, showMenu: true, easterEggs: false,
};
const STORAGE_KEY = 'arc-site-demo-settings';

/** The demo's settings, kept in `localStorage`, and a function that changes some of them. */
export function useDemoSettings() {
    const [settings, setSettings] = useState(loadSettings);
    return [settings, update] as const;

    function update(change: Partial<DemoSettings>) {
        const next = { ...settings, ...change };
        setSettings(next);
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
            // Storage may be unavailable (e.g. blocked site data); the settings last for this visit
        }
    }
}

function loadSettings(): DemoSettings {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
        return {
            view: pickId(VIEWS, saved.view) ?? DEFAULT_SETTINGS.view,
            widgets: pickId(WIDGET_SETS, saved.widgets) ?? DEFAULT_SETTINGS.widgets,
            theme: pickId(THEMES, saved.theme) ?? DEFAULT_SETTINGS.theme,
            allowNotes: typeof saved.allowNotes === 'boolean' ? saved.allowNotes : DEFAULT_SETTINGS.allowNotes,
            showMenu: typeof saved.showMenu === 'boolean' ? saved.showMenu : DEFAULT_SETTINGS.showMenu,
            easterEggs: typeof saved.easterEggs === 'boolean' ? saved.easterEggs : DEFAULT_SETTINGS.easterEggs,
        };
    } catch {
        return DEFAULT_SETTINGS;
    }
}

/** Gets `id` if it is one of `options`' ids. */
function pickId<T extends string>(options: readonly { id: T }[], id: unknown): T | undefined {
    return options.find(option => option.id === id)?.id;
}
