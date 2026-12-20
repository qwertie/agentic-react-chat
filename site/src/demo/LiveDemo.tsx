import {
    ArcViewModel, ChatConfig, cx, darkTheme, lightTheme, makeApiHarness, makeIndexedDBStore, reactive, themeProps,
    type ChatConfigValue,
} from 'agentic-react-chat';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';

import { DemoControls } from './DemoControls.js';
import { DemoMenuBar } from './DemoMenuBar.js';
import { useDemoSettings, WIDGET_SETS, type ViewId, type WidgetSetId } from './demo-settings.js';
import { makeEasterEggConfig } from './easter-eggs.js';
import { makeFakeTerminals } from './fake-terminals.js';
import { DEMO_THEMES } from './themes.js';
import { makeTransformersProvider, type ModelStatus, type TransformersProvider } from './transformers-provider.js';
import { CustomerServiceView } from './views/CustomerServiceView.js';
import { DefaultView } from './views/DefaultView.js';
import { PROJECTS, ProjectsView } from './views/ProjectsView.js';
import type { DemoViewProps } from './views/view-parts.js';
import { WizardView } from './views/WizardView.js';
import { useWidgetSet, WidgetStage, WidgetTheme } from './widget-sets.js';

const MODEL_NAME = 'Falcon-H1-Tiny-90M-Instruct';
const SYSTEM_PROMPT = { native: '', user: 'You are a friendly, concise assistant.' };

/**
 * A real ARC chat backed by Falcon-H1 Tiny running in the browser, assembled in one of several
 * ways (`VIEWS`) from one shared `ArcViewModel`, with controls underneath that switch the view,
 * the @holders widget set, the theme and a few features. The UI shows at once; the ONNX runtime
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

    const eggs = useMemo(makeEasterEggConfig, []);
    const config: ChatConfigValue = settings.easterEggs ? eggs : NO_EGGS;
    const View = VIEW_COMPONENTS[settings.view];
    const theme = DEMO_THEMES[settings.theme][settings.mode];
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
                        <WidgetStage set={widgets} dark={settings.mode === 'dark'}>
                            <ChatConfig theme={theme} allowNotes={settings.allowNotes} {...config}>
                                <View
                                    vm={vm}
                                    placeholder="Ask Falcon-H1 Tiny something…"
                                    gate={<ModelGate status={status} onLoad={loadModel} />}
                                />
                            </ChatConfig>
                        </WidgetStage>
                    </div>
                </div>
            </WidgetTheme>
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

const NO_EGGS: ChatConfigValue = {};
const store = makeIndexedDBStore('arc-site-demo');
const terminals = makeFakeTerminals(['README.md', 'package.json', 'src/']);

/** Empty-conversation content: the Load button, then download progress, then a prompt idea. */
function ModelGate(p: { status: ModelStatus; onLoad: () => void }) {
    const status = p.status;
    if (status.phase === 'ready') {
        return (
            <div className="demo-gate">
                <h3>Falcon-H1 Tiny is ready</h3>
                <p>Running on {getBackendName(status)}. Try “Write a haiku about React hooks.”</p>
            </div>
        );
    }
    return (
        <div className="demo-gate">
            <h3>Run a language model in this tab</h3>
            <p>
                About 100–140 MB downloads from Hugging Face the first time; afterwards your browser
                caches it. Sending a message loads it too.
            </p>
            {status.phase === 'loading' ? (
                <div
                    className="progress"
                    role="progressbar"
                    aria-label="Downloading the model"
                    aria-valuenow={status.total > 0 ? getPercent(status) : undefined}
                >
                    <div className="progress-bar" style={{ width: `${getPercent(status)}%` }} />
                    <span className="progress-label">
                        {status.total > 0 ? `${formatMB(status.loaded)} / ${formatMB(status.total)}` : 'Starting…'}
                    </span>
                </div>
            ) : (
                <button type="button" className="btn btn-primary" onClick={p.onLoad}>
                    Load {MODEL_NAME}
                </button>
            )}
            {status.phase === 'error' && <p className="demo-error">Could not load the model: {status.message}</p>}
        </div>
    );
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

function getBackendName(status: { device: string; dtype: string }): string {
    return `${status.device === 'webgpu' ? 'WebGPU' : 'WASM'} · ${status.dtype}`;
}

function getPercent(status: { loaded: number; total: number }): number {
    return status.total > 0 ? Math.round((status.loaded / status.total) * 100) : 0;
}

function formatMB(bytes: number): string {
    return `${(bytes / 1e6).toFixed(1)} MB`;
}
