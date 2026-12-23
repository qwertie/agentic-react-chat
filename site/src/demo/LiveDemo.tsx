import {
    ArcViewModel, ChatConfig, cx, darkTheme, lightTheme, makeApiHarness, makeIndexedDBStore, reactive, textIcons,
    themeProps, type ChatConfigValue,
} from 'agentic-react-chat';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';

import { DemoControls } from './DemoControls.js';
import { DemoMenuBar } from './DemoMenuBar.js';
import { useDemoSettings, WIDGET_SETS, type ViewId, type WidgetSetId } from './demo-settings.js';
import { makeEasterEggConfig } from './easter-eggs.js';
import { makeFakeTerminals } from './fake-terminals.js';
import { getBackendName, getPercent, ModelGate } from './ModelGate.js';
import { DEMO_THEMES, flattenGradients } from './themes.js';
import { makeTransformersProvider, type ModelStatus, type TransformersProvider } from './transformers-provider.js';
import { CustomerServiceView } from './views/CustomerServiceView.js';
import { DefaultView } from './views/DefaultView.js';
import { PROJECTS, ProjectsView } from './views/ProjectsView.js';
import type { DemoViewProps } from './views/view-parts.js';
import { WizardView } from './views/WizardView.js';
import { isHtmlSet, useWidgetSet, WidgetStage, WidgetTheme } from './widget-sets.js';

const MODEL_NAME = 'Falcon-H1-Tiny-90M-Instruct';
const SYSTEM_PROMPT = { native: '', user: 'You are a friendly, concise assistant.' };

/**
 * A real ARC chat backed by Falcon-H1 Tiny running in the browser, assembled in one of several
 * ways (`VIEWS`) from one shared `ArcViewModel`, with controls underneath that switch the view,
 * the Hydral widget set, the theme and a few features. The UI shows at once; the ONNX runtime
 * is prefetched when the demo scrolls into view, and the model loads when the user clicks Load in
 * an empty conversation or sends a message.
 */
export const LiveDemo = reactive(function LiveDemo() {
    const [status, setStatus] = useState<ModelStatus>({ phase: 'idle' });
    // The worker starts on the first prefetch() or load(), so creating the provider costs nothing.
    const [provider] = useState(() => makeTransformersProvider({
        model: 'onnx-community/Falcon-H1-Tiny-90M-Instruct-ONNX',
        modelName: MODEL_NAME,
        maxContext: 8192,
        maxTokens: 512,
        onStatus: setStatus,
    }));
    const [vm] = useState(() => new ArcViewModel({
        harnesses: [makeApiHarness(provider, { name: 'Transformers.js' })],
        store,
        plugins: [],
        systemPrompt: SYSTEM_PROMPT,
        autoTitle: false,
        terminals,
        initialWorkingFolder: PROJECTS[0].folder,
    }));
    const [settings, changeSettings] = useDemoSettings();
    const { set: widgets, error: widgetError } = useWidgetSet(settings.widgets);
    const active = vm.active;
    useEffect(() => {
        if (settings.view !== 'default' && active?.type === 'settings') {
            void (vm.canGoBack ? vm.goBack() : vm.newThread());
        }
    }, [vm, settings.view, active]);
    const demoRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        void vm.init();
        return () => void vm.dispose();
    }, [vm]);
    useEffect(() => () => provider.dispose(), [provider]);
    useEffect(() => prefetchWhenVisible(demoRef.current!, provider), [provider]);

    const config = useMemo(() => makeDemoConfig(widgets, settings.easterEggs), [widgets, settings.easterEggs]);
    const View = VIEW_COMPONENTS[settings.view];
    const theme = DEMO_THEMES[settings.theme][settings.mode];
    const chatTheme = useMemo(() => (isHtmlSet(widgets) ? theme : flattenGradients(theme)), [widgets, theme]);
    // The controls are on the page, so they follow its color scheme rather than the demo's
    const pageTheme = matchMedia('(prefers-color-scheme: dark)').matches ? darkTheme : lightTheme;
    return (
        <div className={`demo demo-widgets-${widgets}`} id="arc-demo" ref={demoRef}>
            <WidgetTheme key={`window-${widgets}`} set={widgets} theme={theme}>
                <div {...themeProps(theme, cx('demo-window', `demo-theme-${settings.theme}`))}>
                    <div className="demo-titlebar">
                        <span className="demo-titlebar-start">
                            <span className="demo-dots" aria-hidden="true"><i /><i /><i /></span>
                            {settings.showMenu && (
                                <DemoMenuBar vm={vm} settings={settings} onChange={changeSettings}
                                    onLoadModel={loadModel} />
                            )}
                        </span>
                        <span className="demo-title">{MODEL_NAME}</span>
                        <StatusPill status={status} />
                    </div>
                    <div className="demo-body">
                        <WidgetStage set={widgets} theme={theme}>
                            <ChatConfig theme={chatTheme} allowNotes={settings.allowNotes} {...config}>
                                <View
                                    vm={vm}
                                    placeholder="Ask Falcon-H1 Tiny something…"
                                    gate={<ModelGate status={status} modelName={MODEL_NAME} onLoad={loadModel} />}
                                />
                            </ChatConfig>
                        </WidgetStage>
                    </div>
                </div>
            </WidgetTheme>
            {widgets === 'terminal' && (
                <p className="demo-hint">
                    This terminal takes the mouse and the keyboard, Tab included. Press Ctrl+M to leave it.
                </p>
            )}
            {widgetError && (
                <p className="demo-error" role="alert">
                    Could not load the {getLabel(settings.widgets)} widgets; using HTML widgets. {widgetError}
                </p>
            )}
            <WidgetTheme key={`controls-${widgets}`} set={widgets} theme={pageTheme}>
                <DemoControls settings={settings} onChange={changeSettings} />
            </WidgetTheme>
        </div>
    );

    function loadModel() {
        // Failures arrive through onStatus.
        provider.load().catch(() => {});
    }
});

const VIEW_COMPONENTS: Readonly<Record<ViewId, ComponentType<DemoViewProps>>> = {
    default: DefaultView,
    wizard: WizardView,
    service: CustomerServiceView,
    projects: ProjectsView,
};

const store = makeIndexedDBStore('arc-site-demo');
const terminals = makeFakeTerminals(['README.md', 'package.json', 'src/']);

/** Makes the `ChatConfig` for a widget set, with text for icons in the terminal, which has no SVG. */
function makeDemoConfig(widgets: WidgetSetId, easterEggs: boolean): ChatConfigValue {
    const isTerminal = widgets === 'terminal';
    const config = easterEggs ? makeEasterEggConfig(isTerminal) : {};
    return isTerminal ? { ...config, icons: { ...textIcons, ...config.icons } } : config;
}

function StatusPill(p: { status: ModelStatus }) {
    const status = p.status;
    const label = status.phase === 'idle' ? 'Not loaded'
        : status.phase === 'loading' ? (status.total > 0 ? `Downloading ${getPercent(status)}%` : 'Loading…')
        : status.phase === 'ready' ? getBackendName(status)
        : 'Load failed';
    return (
        <span
            className={`demo-status demo-status-${status.phase}`}
            title={status.phase === 'error' ? status.message : undefined}
        >
            <i aria-hidden="true" />
            {label}
        </span>
    );
}

/** Calls `provider.prefetch()` once `element` comes near the viewport; returns a cleanup function. */
function prefetchWhenVisible(element: Element, provider: TransformersProvider) {
    const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
            observer.disconnect();
            provider.prefetch();
        }
    }, { rootMargin: '100px' });
    observer.observe(element);
    return () => observer.disconnect();
}

function getLabel(id: WidgetSetId): string {
    return WIDGET_SETS.find(set => set.id === id)?.label ?? id;
}
