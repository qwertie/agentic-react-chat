import {
    initUi, m, type FullButtonProps, type FullInfoTipProps, type FullModalProps, type FullPopupProps, type Head,
    type SwitchProps, type TextAreaProps, type TextBoxProps,
} from '@holders/core/react';
import { Button, CheckBox, htmlHead, InfoTip, Modal, Popup, TextArea, TextBox } from '@holders/html';
import type { ChatTheme } from 'agentic-react-chat';
import { useEffect, useState, type ReactNode } from 'react';

import type { WidgetSetId } from './demo-settings.js';

/** Installs the widgets of set `wanted` in @holders' registries, which every ARC component
 *  renders through, as soon as they're loaded (the MUI and 3D sets load on demand), and returns
 *  the set installed and any loading error. It installs them while rendering, so components
 *  rendered next use them. The view must remount when the set changes (e.g. by its `key`), since React
 *  keeps the components it already made. */
export function useWidgetSet(wanted: WidgetSetId): { set: WidgetSetId; error?: string } {
    const [, setLoadCount] = useState(0);
    const [error, setError] = useState<string>();
    const installed = isLoaded(wanted) ? wanted : 'html';
    if (installed !== installedSet) {
        initUi({ heads: getHeads(installed) });
        installedSet = installed;
    }
    useEffect(() => {
        let isCurrent = true;
        if (!isLoaded(wanted)) {
            setError(undefined);
            load(wanted).then(() => {
                if (isCurrent) {
                    setLoadCount(count => count + 1);
                }
            }, (reason: unknown) => {
                if (isCurrent) {
                    setError(reason instanceof Error ? reason.message : String(reason));
                }
            });
        }
        return () => {
            isCurrent = false;
        };
    }, [wanted]);
    return { set: installed, error: installed === wanted ? undefined : error };
}

/** What set `id` needs around the chat: a 3D stage for `@holders/html-3d`, else nothing. */
export function WidgetStage(p: { set: WidgetSetId; dark: boolean; children: ReactNode }) {
    const Stage3d = html3d?.Stage3d;
    return p.set === '3d' && Stage3d ? (
        <Stage3d mode={p.dark ? 'dark' : 'light'} fallback="auto" parallaxStrength={0} bezel={false}
            showLightFixtures={false} containerDefaults={STAGE_CONTAINERS} className="demo-stage">
            {p.children}
        </Stage3d>
    ) : p.children;
}

/** Applies a MUI theme when the MUI widget set is selected; other sets use CSS variables. */
export function WidgetTheme(p: { set: WidgetSetId; theme: ChatTheme; children: ReactNode }) {
    const MuiTheme = mui?.MuiTheme;
    return p.set === 'mui' && MuiTheme ? <MuiTheme theme={p.theme}>{p.children}</MuiTheme> : p.children;
}

// "Retro 95": a partial head that replaces a few registry entries with bevelled, gray versions
// of the HTML head's widgets. Every widget that renders one of these entries changes too: e.g.
// `m.MenuButton` renders `m.Button`, and `m.Menu` and ARC's drop-downs render `c.Popup`. ARC's
// chat.css resets the HTML head's own look of ARC's buttons, so these add class names (styled in
// demo.css) rather than a holders theme.

function RetroButton(p: FullButtonProps) {
    return <Button {...p} className={joinClasses(p.className, 'w95-btn')} />;
}

function RetroTextBox<T = string>(p: TextBoxProps<T>): ReactNode {
    return <TextBox {...p} className={joinClasses(p.className, 'w95-field')} />;
}

function RetroTextArea<T = string>(p: TextAreaProps<T>): ReactNode {
    return <TextArea {...p} className={joinClasses(p.className, 'w95-field')} />;
}

/** Switches become check boxes, as nobody had switches in 1995. */
function RetroSwitch(p: SwitchProps) {
    return <CheckBox {...p} className={joinClasses(p.className, 'w95-check')} />;
}

function RetroInfoTip(p: FullInfoTipProps) {
    return <InfoTip {...p} className={joinClasses(p.className, 'w95-infotip')}
        icon={p.icon ?? <m.Span className="w95-infotip-icon">?</m.Span>} />;
}

function RetroPopup(p: FullPopupProps) {
    return <Popup {...p} className={joinClasses(p.className, 'w95-popup')} />;
}

function RetroModal(p: FullModalProps) {
    return <Modal {...p} className={joinClasses(p.className, 'w95-modal')} />;
}

const retroHead: Head = {
    e: { TextBox: RetroTextBox, TextArea: RetroTextArea, Switch: RetroSwitch },
    c: { Popup: RetroPopup, Modal: RetroModal },
    m: { Button: RetroButton, InfoTip: RetroInfoTip },
};

// The sets loaded on demand
let html3d: typeof import('@holders/html-3d') | undefined;
let mui: typeof import('./mui-widgets.js') | undefined;
let installedSet: WidgetSetId | undefined;

function isLoaded(id: WidgetSetId): boolean {
    return id === '3d' ? Boolean(html3d) : id === 'mui' ? Boolean(mui) : true;
}

async function load(id: WidgetSetId) {
    if (id === '3d') {
        html3d = await import('@holders/html-3d');
    } else if (id === 'mui') {
        mui = await import('./mui-widgets.js');
    }
}

function getHeads(id: WidgetSetId): Head | readonly Head[] {
    return id === 'retro' ? [htmlHead, retroHead]
        : id === '3d' && html3d ? html3d.html3dHead
        : id === 'mui' && mui ? mui.htmlMuiHead
        : htmlHead;
}

/** Lit backdrops for the stage's scrolling areas only, so that the chat's panes stay flat. */
const STAGE_CONTAINERS = { splitPane: false, groupBox: false, listBox: false } as const;

function joinClasses(...names: (string | undefined)[]): string {
    return names.filter(Boolean).join(' ');
}
