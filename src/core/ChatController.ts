import { FollowupInterrupt, makeApiHarness } from '../harnesses/api-harness.js';
import { t } from '../i18n.js';
import { WatchableBase } from '../reactivity.js';
import { makeIndexedDBStore } from '../store/indexeddb-store.js';
import { findFolderIconUrl } from './folder-icon.js';
import {
    derivePreviewFromTurns, makeEmptyAnnotations, makeMemoryStore, makeUnlistedOverlay,
} from '../store/memory-store.js';
import type {
    AgentEvent,
    AgentHarness,
    AgentSession,
    AgentWake,
    BlockAnnotation,
    ChatTurn,
    ContextUsage,
    EffortLevel,
    HarnessBilling,
    HtmlFileLink,
    ImageAttachment,
    InferenceProvider,
    InlineHtmlBlock,
    MarginNote,
    ModelInfo,
    PanelTab,
    ProviderCapabilities,
    QuestionRecord,
    SystemPromptConfig,
    ThreadAnnotations,
    ThreadMeta,
    ThreadSearchHit,
    ThreadStatus,
    ThreadStore,
    ToolCallRecord,
    ToolExecutionContext,
    SubagentStatus,
    ToolPlugin,
    TurnMetrics,
    TurnPart,
    WorkspaceAdapter,
} from '../types.js';
import type { TerminalBackend } from '../terminals/terminal-types.js';
import { buildSystemPrompt } from './system-prompt.js';

const DEFAULT_WINDOW_SIZE = 20;
const NEW_CONVERSATION_KEY = '__new__';
const DEFAULT_TYPE = 'chat';
const PROMPT_TITLE_LENGTH = 50;
const DEFAULT_DRAFT_STORAGE_KEY = 'arc.drafts';
const DEFAULT_SETTINGS_STORAGE_KEY = 'arc.settings';
/** Effort levels offered for models that don't list theirs. */
const DEFAULT_EFFORTS: readonly EffortLevel[] = ['none', 'low', 'medium', 'high'];
const DEFAULT_FOLLOWUP_DELAY_MS = 10_000;
const NO_FOLLOWUPS: readonly FollowupEntry[] = [];
/** Abort reasons, which harnesses pass on to the agent (e.g. for tools that didn't run). */
const FOLLOWUP_INTERRUPT = new FollowupInterrupt('the user interrupted to send a new message');
const USER_STOP = new Error('the user stopped the agent');
const AUTO_TITLE_SYSTEM_PROMPT =
    'Generate a concise 3-6 word title for this conversation. Output only the title without quotes.';

/** Configuration options for `ChatController`. */
export interface ChatControllerOptions {
    /** Run the agent turns; the user can switch between their models, even mid-conversation. The
     *  first is the default. Required unless `provider` is given. */
    harnesses?: readonly AgentHarness[];
    /** Shorthand for `harnesses: [makeApiHarness(provider)]`. */
    provider?: InferenceProvider;
    store?: ThreadStore;
    plugins?: readonly ToolPlugin[];
    systemPrompt?: SystemPromptConfig;
    /** Initial value of `autoTitleEnabled` (default `true`); `'auto'` enables it only when
     *  `harness.getCapabilities().maxConcurrency > 1`. */
    autoTitle?: 'auto' | boolean;
    /** Initial value of `groupByFolder`. */
    groupByFolder?: boolean;
    windowSize?: number;
    initialWorkingFolder?: string;
    temperature?: number;
    maxTokens?: number;
    /** `localStorage` key for persisting unsent drafts across tab/page reloads (`false` disables). */
    draftStorageKey?: string | false;
    /** `localStorage` key for saving settings (`setSetting`) across reloads (`false` disables).
     *  Saved settings override the initial values given here. */
    settingsStorageKey?: string | false;
    /** Initial value of `followupMode` (default `'queue'`). */
    followupMode?: FollowupMode;
    /** Age in ms a response must reach before a Send soon message may cut it short (default
     *  10000). */
    followupDelayMs?: number;
    /** Decides whether a Send soon message may cut the streaming response short after `ctx.event`
     *  (default `isDefaultFollowupPoint`). Messages always go after the tool results of a round. */
    isFollowupPoint?(ctx: FollowupPointContext): boolean;
    /** Opens shells for the user, in the BottomTray and in right-panel tabs. */
    terminals?: TerminalBackend;
}

/** What a conversation shows beside its transcript. */
interface PanelState {
    /** The right panel's tabs. */
    tabs: PanelTab[];
    active?: string;
    open: boolean;
    trayOpen?: boolean;
    /** Names the BottomTray's terminal once it has opened. */
    trayTerminalId?: string;
}

/** Fields to change in a `ThreadMeta`, or a function of it that gets them (`undefined` changes
 *  nothing). */
export type ThreadMetaChange =
    | Partial<Omit<ThreadMeta, 'id'>>
    | ((meta: ThreadMeta) => Partial<Omit<ThreadMeta, 'id'>> | undefined);

/** A value of a setting saved by `ChatController.setSetting`. */
export type SettingValue = string | number | boolean;
/** The type of a setting whose fallback has type `T`. */
export type WidenedSetting<T extends SettingValue> = T extends boolean ? boolean : T extends number ? number : string;

/** A model offered by one of the controller's harnesses. */
export interface HarnessModel extends ModelInfo {
    harnessId: string;
}

/** How a message sent while the agent works is delivered: when the agent stops (`'queue'`),
 *  at the next safe point (`'soon'`), or at once, interrupting tool calls (`'now'`). */
export type FollowupMode = 'queue' | 'soon' | 'now';

/** A message sent while the agent was working, waiting to be delivered. */
export interface QueuedFollowup {
    id: string;
    text: string;
    pictures?: ImageAttachment[];
    /** Delivered at the next safe point instead of when the agent stops. */
    soon: boolean;
}

/** What `isFollowupPoint` sees while a response streams and a Send soon message waits. */
export interface FollowupPointContext {
    /** The event just received. */
    event: AgentEvent;
    /** Milliseconds since the current step of the turn began. */
    elapsedMs: number;
    /** `ChatControllerOptions.followupDelayMs`. */
    delayMs: number;
}

/** Optional per-prompt overrides accepted by `ChatController.send`. */
export interface SendOverrides {
    /** `AgentHarness.id` of the harness to run the prompt with. */
    harness?: string;
    model?: string;
    effort?: EffortLevel;
    workingFolder?: string;
    temperature?: number;
    maxTokens?: number;
    /** `localStorage` key for persisting unsent drafts across tab/page reloads (`false` disables). */
    draftStorageKey?: string | false;
}

interface PendingQuestionEntry {
    threadId: string;
    turnId: string;
    record: QuestionRecord;
    async: boolean;
    resolve?: (record: QuestionRecord) => void;
    timer?: ReturnType<typeof setTimeout>;
    cleanupAbort?: () => void;
}

type UserInput = Pick<QueuedFollowup, 'text' | 'pictures'> & Pick<ChatTurn, 'sender'>;
/** A turn an agent started on its own, waiting for its conversation to be idle. */
interface PendingWake {
    harnessId: string;
    wake: AgentWake;
}
/** A queued follow-up with the settings captured when it was sent. */
interface FollowupEntry extends QueuedFollowup {
    captured: CapturedRunSettings;
}
type AgentTurnOutcome = 'done' | 'failed' | 'stopped' | 'interrupted';

interface CapturedRunSettings {
    harness?: string;
    model?: string;
    effort?: EffortLevel;
    workingFolder?: string;
    temperature?: number;
    maxTokens?: number;
    /** `localStorage` key for persisting unsent drafts across tab/page reloads (`false` disables). */
    draftStorageKey?: string | false;
}

/** Central state container and agentic tool loop orchestrator for chat UIs. */
export class ChatController extends WatchableBase {
    private readonly store: ThreadStore;
    private readonly windowSize: number;
    private readonly defaultTemperature: number | undefined;
    private readonly defaultMaxTokens: number | undefined;
    private readonly draftStorageKey: string | false;
    private readonly settingsStorageKey: string | false;
    private readonly settings: Record<string, unknown>;
    private readonly followupDelayMs: number;
    private readonly isFollowupPoint: (ctx: FollowupPointContext) => boolean;

    private readonly _harnesses: readonly AgentHarness[];
    private readonly _plugins: readonly ToolPlugin[];
    private readonly _systemPrompt: SystemPromptConfig | undefined;
    private readonly _workspace: WorkspaceAdapter | undefined;
    private readonly _terminals: TerminalBackend | undefined;
    /** What `openTerminalTab` types into new terminals, by terminal id. */
    private readonly terminalInputs = new Map<string, string>();

    private _threads: ThreadMeta[] = [];
    /** Subagent metadata updated in memory before asynchronous writes reach the store. */
    private readonly subagentMetas = new Map<string, ThreadMeta>();
    /** The turns of subagents' conversations loaded for display. */
    private readonly subagentTurns = new Map<string, readonly ChatTurn[]>();
    /** Orders the writes of each subagent's conversation. */
    private readonly subagentWrites = new Map<string, Promise<void>>();
    private readonly pendingWakes = new Map<string, PendingWake[]>();
    private _activeThreadId: string | undefined;
    private _turns: ChatTurn[] = [];
    private _windowStartIndex = 0;
    private _hasEarlierTurns = false;
    private _totalTurns = 0;
    private readonly runs = new Map<string, AbortController>();
    /** Runs the user stopped, which may have been aborted earlier by an Interrupt. */
    private readonly stoppedRuns = new WeakSet<AbortController>();
    private readonly annotationWrites = new Map<string, Promise<void>>();
    private readonly metaWrites = new Map<string, Promise<void>>();
    private readonly liveTurns = new Map<string, ChatTurn>();
    /** Icons found by `getFolderIconUrl`, by folder; `null` while looking or if there is none. */
    private readonly folderIcons = new Map<string, string | null>();
    private _models: readonly HarnessModel[] = [];
    private _billing: Readonly<Record<string, HarnessBilling>> = {};
    /** The latest lookup for each harness; older replies must not replace its result. */
    private readonly billingLoads = new Map<string, symbol>();
    private _harnessId: string;
    private _model: string | undefined;
    private _effort: EffortLevel | undefined;
    private readonly initialFolder: string | undefined;
    private _workingFolder: string | undefined;
    private _composerDraft = '';
    private _composerPictures: ImageAttachment[] = [];
    private _annotations: ThreadAnnotations = makeEmptyAnnotations();
    private readonly panels = new Map<string, PanelState>();
    private _contextUsage: ContextUsage = { usedTokens: 0 };
    private _searchQuery = '';
    private _searchHits: ThreadSearchHit[] = [];
    private _showArchived = false;
    private _autoTitleEnabled: boolean;
    private _groupByFolder: boolean;
    private _activeType = DEFAULT_TYPE;
    private _followupMode: FollowupMode;

    private selectSeq = 0;
    private readonly sessions = new Map<string, AgentSession>();
    private readonly pendingQuestions = new Map<string, PendingQuestionEntry>();
    private readonly followupQueues = new Map<string, readonly FollowupEntry[]>();
    private readonly drafts = new Map<string, { text: string; pictures: ImageAttachment[] }>();
    private readonly unlistedIds = new Set<string>();
    /** Keys of the conversations the user navigated away from, most recent last. */
    private history: string[] = [];
    /** Key of the unsent new conversation shown when no thread is active. */
    private _newConversationKey = NEW_CONVERSATION_KEY;
    private preferNewOnInit = false;

    constructor(options: ChatControllerOptions) {
        super();
        this._harnesses = resolveHarnesses(options);
        this._harnessId = this._harnesses[0].id;
        this._plugins = options.plugins ? [...options.plugins] : [];
        this._systemPrompt = options.systemPrompt;
        this._workspace = findFirstWorkspace(this._plugins);
        this._terminals = options.terminals;
        const store = options.store ?? (typeof indexedDB !== 'undefined' ? makeIndexedDBStore() : makeMemoryStore());
        this.store = makeUnlistedOverlay(store, this.unlistedIds);
        this.windowSize = options.windowSize ?? DEFAULT_WINDOW_SIZE;
        this.defaultTemperature = options.temperature;
        this.defaultMaxTokens = options.maxTokens;
        this.draftStorageKey = options.draftStorageKey ?? DEFAULT_DRAFT_STORAGE_KEY;
        this.followupDelayMs = options.followupDelayMs ?? DEFAULT_FOLLOWUP_DELAY_MS;
        this.isFollowupPoint = options.isFollowupPoint ?? isDefaultFollowupPoint;
        this.settingsStorageKey = options.settingsStorageKey ?? DEFAULT_SETTINGS_STORAGE_KEY;
        this.settings = loadSettings(this.settingsStorageKey);
        this._followupMode = parseFollowupMode(this.getSetting('followupMode', options.followupMode ?? 'queue'));
        this.initialFolder = options.initialWorkingFolder;
        this._workingFolder = this.initialFolder;
        this._autoTitleEnabled = this.getSetting('autoTitle',
            resolveInitialAutoTitle(options.autoTitle, this._harnesses[0]));
        this._groupByFolder = this.getSetting('groupByFolder', options.groupByFolder ?? false);
        this._showArchived = this.getSetting('showArchived', false);
        this._contextUsage = { usedTokens: 0, maxTokens: this.getMaxContext() };
        this.loadPersistedDrafts();
        this.loadDraftIntoComposer(this._newConversationKey);
    }

    get threads(): readonly ThreadMeta[] {
        return this._threads;
    }

    get activeThreadId(): string | undefined {
        return this._activeThreadId;
    }

    get turns(): readonly ChatTurn[] {
        return this._turns;
    }

    get hasEarlierTurns(): boolean {
        return this._hasEarlierTurns;
    }

    get totalTurns(): number {
        return this._totalTurns;
    }

    /** Key of the selected conversation: its thread ID, or else the key of the unsent new
     *  conversation (see `newConversationDrafts`). */
    get activeKey(): string {
        return this._activeThreadId ?? this._newConversationKey;
    }

    get busy(): boolean {
        return this.isThreadBusy(this.activeKey);
    }

    get busyThreadId(): string | undefined {
        return this.busy ? this._activeThreadId : undefined;
    }

    /** Whether a specific conversation has a pending or streaming request. */
    isThreadBusy(id: string): boolean {
        return this.runs.has(id);
    }

    /** What the conversation `id` is doing, or `undefined` if there's nothing to report. */
    getThreadStatus(id: string): ThreadStatus | undefined {
        if ([...this.pendingQuestions.values()].some(entry => entry.threadId === id)) {
            return 'question';
        }
        if (this.isThreadBusy(id)) {
            const isToolRunning = this.liveTurns.get(id)?.toolCalls?.some(call => call.running && !call.agent);
            return isToolRunning ? 'waiting' : 'working';
        }
        if (this.subagentMetas.get(id)?.agent?.status === 'running') {
            return 'working';
        }
        return this._threads.find(thread => thread.id === id)?.unread ? 'done' : undefined;
    }

    /** Models the harnesses offer (empty until `init` lists them, or if they list none). */
    get models(): readonly HarnessModel[] {
        return this._models;
    }

    /** The harnesses the user can choose from (`ChatControllerOptions.harnesses`). */
    get harnesses(): readonly AgentHarness[] {
        return this._harnesses;
    }

    /** How a harness is billed (`AgentHarness.getBilling`), once `init` or `refreshBilling` has
     *  learned it. */
    getBilling(harnessId: string): HarnessBilling | undefined {
        return this._billing[harnessId];
    }

    /** Asks the harnesses (or one) again how they're billed, e.g. after the user signs in. */
    async refreshBilling(harnessId?: string): Promise<void> {
        const harnesses = harnessId === undefined ? this._harnesses : [this.findHarness(harnessId)];
        await this.loadBilling(harnesses, true);
    }

    /** The harness that runs the next prompt. */
    get harness(): AgentHarness {
        return this.findHarness(this._harnessId);
    }

    /** The chosen model, or else the harness's default model (if it lists any). */
    get model(): string | undefined {
        return this._model ?? this.getDefaultModel(this._harnessId);
    }

    /** The `ModelInfo` of `model`. */
    get modelInfo(): HarnessModel | undefined {
        return this.findModelInfo(this._harnessId, this.model);
    }

    /** Capabilities of the harness, overridden by those of the chosen model. */
    get capabilities(): ProviderCapabilities {
        return { ...this.harness.getCapabilities?.(), ...this.modelInfo?.capabilities };
    }

    /** The effort level chosen in this conversation, or else the model's `getDefaultEffort`. */
    get effort(): EffortLevel | undefined {
        return this._effort ?? this.getDefaultEffort(this._harnessId, this.model);
    }

    /** The `ModelInfo` of the model `model` of the harness `harnessId`. */
    findModelInfo(harnessId: string, model: string | undefined): HarnessModel | undefined {
        return this._models.find(info => info.harnessId === harnessId && info.id === model);
    }

    /** The effort levels that a model accepts (the common ones if it doesn't say). */
    getEfforts(harnessId: string, model: string | undefined): readonly EffortLevel[] {
        return this.findModelInfo(harnessId, model)?.efforts ?? DEFAULT_EFFORTS;
    }

    /** The effort level that new conversations and model switches start with: the one chosen
     *  with `setDefaultEffort`, or else the model's own default (`undefined` if unknown). */
    getDefaultEffort(harnessId: string, model: string | undefined): EffortLevel | undefined {
        const chosen = this.getSetting(makeModelSettingKey('defaultEffort', harnessId, model), '');
        return this.getEfforts(harnessId, model).find(effort => effort === chosen)
            ?? this.findModelInfo(harnessId, model)?.defaultEffort;
    }

    /** Sets the effort level that new conversations and model switches start with (`undefined`:
     *  the model's own default). */
    setDefaultEffort(harnessId: string, model: string | undefined, effort: EffortLevel | undefined): void {
        this.setSetting(makeModelSettingKey('defaultEffort', harnessId, model), effort ?? '');
    }

    /** Gets the model that a harness starts with when the user switches to it: the one chosen with
     *  `setDefaultModel` if the harness lists it, or else the harness's own default. */
    getDefaultModel(harnessId: string): string | undefined {
        const listed = this._models.filter(model => model.harnessId === harnessId);
        const chosen = this.getSetting(makeModelSettingKey('defaultModel', harnessId, undefined), '');
        return (listed.find(model => model.id === chosen) ?? listed.find(model => model.isDefault) ?? listed[0])?.id;
    }

    /** Sets the model that a harness starts with (`undefined`: the harness's own default). */
    setDefaultModel(harnessId: string, model: string | undefined): void {
        this.setSetting(makeModelSettingKey('defaultModel', harnessId, undefined), model ?? '');
    }

    /** Whether the model picker offers a model; the user can hide models in Settings. */
    isModelShown(harnessId: string, model: string | undefined): boolean {
        return !this.getSetting(makeModelSettingKey('hideModel', harnessId, model), false);
    }

    /** Shows or hides a model in the model picker. */
    setModelShown(harnessId: string, model: string | undefined, shown: boolean): void {
        this.setSetting(makeModelSettingKey('hideModel', harnessId, model), !shown);
    }

    get workingFolder(): string | undefined {
        return this._workingFolder;
    }

    get composerDraft(): string {
        return this._composerDraft;
    }

    get composerPictures(): readonly ImageAttachment[] {
        return this._composerPictures;
    }

    /** Keys of the unsent new conversations that have text or pictures, newest first. */
    get newConversationDrafts(): readonly string[] {
        return [...this.drafts.keys()].filter(key => isNewConversationKey(key) && this.hasDraft(key)).reverse();
    }

    /** True when the conversation `id` has unsent text or pictures in its composer. */
    hasDraft(id: string): boolean {
        const entry = this.drafts.get(id);
        return Boolean(entry && (entry.text.trim().length > 0 || entry.pictures.length > 0));
    }

    /** Short preview line for the unsent draft of conversation `key`, e.g. for `ThreadList`. */
    getDraftPreview(key: string): string {
        const entry = this.drafts.get(key);
        if (!entry) {
            return '';
        }
        const firstLine = entry.text.trim().split(/\r?\n/, 1)[0] ?? '';
        if (firstLine) {
            return firstLine.slice(0, 80);
        }
        return entry.pictures.length > 0 ? t('{n} picture(s)', { n: entry.pictures.length }) : '';
    }

    get annotations(): ThreadAnnotations {
        return this._annotations;
    }

    get panelTabs(): readonly PanelTab[] {
        return this.getPanel().tabs;
    }

    get activePanelTabId(): string | undefined {
        return this.getPanel().active;
    }

    get rightPanelOpen(): boolean {
        return this.getPanel().open;
    }

    get contextUsage(): ContextUsage {
        return this._contextUsage;
    }

    get searchQuery(): string {
        return this._searchQuery;
    }

    get searchHits(): readonly ThreadSearchHit[] {
        return this._searchHits;
    }

    get showArchived(): boolean {
        return this._showArchived;
    }

    get autoTitleEnabled(): boolean {
        return this._autoTitleEnabled;
    }

    /** Whether `ThreadList` groups conversations under their working folders. */
    get groupByFolder(): boolean {
        return this._groupByFolder;
    }

    /** `ThreadMeta.type` of the selected conversation (default `'chat'`). */
    get activeType(): string {
        return this._activeType;
    }

    /** Whether `goBack` has a conversation to return to. */
    get canGoBack(): boolean {
        return this.history.some(key => key !== this.activeKey);
    }

    /** How `send` delivers messages while the agent works in the selected conversation. */
    get followupMode(): FollowupMode {
        return this._followupMode;
    }

    /** Messages sent while the agent worked in the selected conversation, awaiting delivery. */
    get followups(): readonly QueuedFollowup[] {
        return this.getFollowups(this.activeKey);
    }

    get workspace(): WorkspaceAdapter | undefined {
        return this._workspace;
    }

    /** Opens shells for the user (`ChatControllerOptions.terminals`). */
    get terminals(): TerminalBackend | undefined {
        return this._terminals;
    }

    get plugins(): readonly ToolPlugin[] {
        return this._plugins;
    }

    get systemPrompt(): SystemPromptConfig | undefined {
        return this._systemPrompt;
    }

    /** Loads persisted threads and activates the unsent new-conversation draft (if active) or latest thread. */
    async init(): Promise<void> {
        const models = Promise.all(this._harnesses.map(async harness => {
            const listed = await harness.listModels?.().catch(() => []) ?? [];
            return listed.map(model => ({ ...model, harnessId: harness.id }));
        }));
        void this.loadBilling(this._harnesses, false);
        await this.refreshThreads();
        this._models = (await models).flat();
        if (this.preferNewOnInit && this.hasDraft(this._newConversationKey)) {
            this.startNewConversation(this._newConversationKey);
            return;
        }
        if (this._threads.length > 0) {
            await this.selectThreadCore(this._threads[0].id);
        } else {
            this.resetActiveThreadState();
            this.notify();
        }
    }

    private async loadBilling(harnesses: readonly AgentHarness[], fresh: boolean): Promise<void> {
        await Promise.all(harnesses.map(async harness => {
            const load = Symbol();
            this.billingLoads.set(harness.id, load);
            const billing = await harness.getBilling?.(fresh).catch(() => undefined);
            if (billing && this.billingLoads.get(harness.id) === load) {
                this._billing = { ...this._billing, [harness.id]: billing };
                this.notify();
            }
        }));
    }

    /** Switches to the unsent new conversation `key` (from `newConversationDrafts`), or else to a
     *  blank one, keeping the drafts of the others. */
    startNewConversation(key?: string): void {
        const nextKey = key ?? (this.drafts.has(this._newConversationKey)
            ? `${NEW_CONVERSATION_KEY}:${makeId('new')}`
            : this._newConversationKey);
        this.recordHistory(nextKey);
        this.startNewConversationCore(nextKey);
    }

    private startNewConversationCore(key: string): void {
        this._newConversationKey = key;
        this.resetActiveThreadState();
        this.persistDrafts(key);
        this.notify();
    }

    /** Clears the draft of the unsent new conversation `key` from memory and storage. */
    discardNewConversationDraft(key: string): void {
        this.killTerminals(key);
        this.panels.delete(key);
        this.drafts.delete(key);
        this.history = this.history.filter(entry => entry !== key);
        if (key === this.activeKey) {
            this.loadDraftIntoComposer(key);
        }
        this.persistDrafts();
        this.notify();
    }

    /** Creates and selects a fresh empty thread. */
    async newThread(type?: string): Promise<ThreadMeta> {
        this.recordHistory();
        this._effort = undefined;
        return this.makeThread(undefined, type);
    }

    /** Selects a conversation that is kept in memory and left out of `threads`, e.g. a settings
     *  page, starting it over in the current working folder. */
    async openUnlisted(meta: Pick<ThreadMeta, 'id' | 'title' | 'type'>): Promise<void> {
        this.unlistedIds.add(meta.id);
        // Saved synchronously in memory, so a later navigation can supersede this selection
        void this.store.saveThreadMeta(this.makeMeta(meta.id, meta.title, meta.type));
        await this.selectThread(meta.id);
    }

    /** Returns to the conversation the user was in before, skipping deleted ones. */
    async goBack(): Promise<void> {
        let key = this.history.pop();
        while (key === this.activeKey) {
            key = this.history.pop();
        }
        if (key !== undefined && isNewConversationKey(key)) {
            this.startNewConversationCore(key);
        } else if (key !== undefined) {
            await this.selectThreadCore(key);
        }
    }

    private async makeThread(run?: AbortController, type?: string, title = t('New chat')): Promise<ThreadMeta> {
        const seq = ++this.selectSeq;
        const fromKey = this.activeKey;
        const meta = this.makeMeta(makeId('thr'), title, type);
        await this.store.saveThreadMeta(meta);
        await this.refreshThreads();
        if (run) {
            this.runs.set(meta.id, run);
            moveEntry(this.panels, fromKey, meta.id);
            moveEntry(this.followupQueues, fromKey, meta.id);
            this.history = this.history.map(key => (key === fromKey ? meta.id : key));
        }
        if (seq !== this.selectSeq) {
            return meta;
        }
        this._activeThreadId = meta.id;
        this._activeType = type ?? DEFAULT_TYPE;
        this._turns = [];
        this._windowStartIndex = 0;
        this._hasEarlierTurns = false;
        this._totalTurns = 0;
        this._annotations = makeEmptyAnnotations();
        this._contextUsage = { usedTokens: 0, maxTokens: this.getMaxContext() };
        this.loadDraftIntoComposer(meta.id);
        this.persistDrafts(meta.id);
        this.notify();
        return meta;
    }

    /** Selects an existing thread and loads its trailing turn window and annotations. */
    async selectThread(id: string): Promise<void> {
        this.recordHistory(id);
        await this.selectThreadCore(id);
    }

    private async selectThreadCore(id: string): Promise<void> {
        const seq = ++this.selectSeq;
        const meta = await this.store.getThreadMeta(id);
        if (!meta || seq !== this.selectSeq) {
            return;
        }
        const [win, annotations] = await Promise.all([
            this.store.loadWindow(id, { limit: this.windowSize }),
            this.loadAnnotations(id),
        ]);
        if (seq !== this.selectSeq) {
            return;
        }
        this._activeThreadId = id;
        this._activeType = meta.type ?? DEFAULT_TYPE;
        this._turns = win.turns;
        this._windowStartIndex = win.startIndex;
        this._hasEarlierTurns = win.hasEarlier;
        this._totalTurns = win.totalTurns;
        this._annotations = annotations;
        this._workingFolder = meta.workingFolder;
        if (meta.harness && this._harnesses.some(harness => harness.id === meta.harness)) {
            this._harnessId = meta.harness;
            this._model = meta.model;
            this._effort = meta.effort;
        }
        this._contextUsage = deriveContextUsage(win.turns, this.getMaxContext());
        const live = this.liveTurns.get(id);
        if (live) {
            this.syncTurnInWindow(id, live);
            this._contextUsage = deriveContextUsage(this._turns, this.getMaxContext());
        }
        if (annotations.draft) {
            this.drafts.set(id, annotations.draft);
        }
        this.loadDraftIntoComposer(id);
        this.persistDrafts(id);
        this.notify();
        // Reads `unread` again, as a run may have finished since `meta` was loaded
        await this.updateThreadMeta(id, current => (current.unread ? { unread: undefined } : undefined));
    }

    /** Prepends the next earlier page of turns into the active thread window. */
    async loadEarlierTurns(): Promise<void> {
        if (!this._activeThreadId || !this._hasEarlierTurns) {
            return;
        }
        const threadId = this._activeThreadId;
        const seq = this.selectSeq;
        const win = await this.store.loadWindow(threadId, {
            limit: this.windowSize,
            beforeIndex: this._windowStartIndex,
        });
        if (this._activeThreadId !== threadId || seq !== this.selectSeq) {
            return;
        }
        const existingIds = new Set(this._turns.map(turn => turn.id));
        const prepended = win.turns.filter(turn => !existingIds.has(turn.id));
        this._turns = [...prepended, ...this._turns];
        this._windowStartIndex = win.startIndex;
        this._hasEarlierTurns = win.hasEarlier;
        this._totalTurns = win.totalTurns;
        this.notify();
    }

    /** Sends a user prompt and runs the append-only agentic streaming + tool loop. While the agent
     *  works, queues the prompt as a follow-up delivered according to `followupMode`. */
    async send(
        text: string,
        pictures?: readonly ImageAttachment[],
        overrides?: SendOverrides,
    ): Promise<void> {
        const pics = pictures && pictures.length > 0 ? [...pictures] : undefined;
        if (!text.trim() && !pics) {
            return;
        }
        const captured = this.captureRunSettings(overrides);
        if (this.busy) {
            this.queueFollowup(text, pics, captured);
            return;
        }

        const key = this.activeKey;
        const run = new AbortController();
        this.runs.set(key, run);
        this.notify();
        try {
            const threadId = this._activeThreadId
                ?? (await this.makeThread(run, undefined, makePromptTitle(text))).id;
            if (threadId !== key) {
                this.runs.delete(key);
            }
            this.drafts.delete(key);
            if (threadId === this._activeThreadId) {
                this.clearComposer();
            } else {
                this.persistDrafts();
            }
            await this.sendOnThread(threadId, [{ text, pictures: pics }], captured, run);
        } finally {
            if (this.runs.get(key) === run) {
                this.runs.delete(key);
            }
            this.notify();
        }
    }

    /** Aborts generation in the selected conversation and its subagents, leaving queued follow-ups
     *  unsent. */
    stop(): void {
        const run = this.runs.get(this.activeKey);
        if (run) {
            this.stoppedRuns.add(run);
            run.abort(USER_STOP);
            // A run that an Interrupt already aborted spared its subagents
            for (const agentId of this.findRunningSubagents()) {
                this.stopAgent(agentId);
            }
        }
    }

    /** Sets how `send` delivers messages while the agent works. */
    setFollowupMode(mode: FollowupMode): void {
        this._followupMode = mode;
        this.setSetting('followupMode', mode);
    }

    /** Marks a queued follow-up for delivery at the next safe point (at once if the agent is
     *  idle), or back to waiting until the agent stops. */
    setFollowupSoon(id: string, soon: boolean): void {
        const key = this.activeKey;
        this.setFollowups(key, this.getFollowups(key).map(f => (f.id === id ? { ...f, soon } : f)));
        const threadId = this._activeThreadId;
        if (soon && threadId && !this.isThreadBusy(threadId)) {
            const due = this.takeFollowups(threadId, true);
            void this.sendOnThread(threadId, due, due[due.length - 1].captured);
        }
    }

    /** Delivers a queued follow-up at once, cutting short the response or tool calls in progress. */
    interruptWithFollowup(id: string): void {
        const key = this.activeKey;
        if (this.getFollowups(key).some(f => f.id === id)) {
            this.runs.get(key)?.abort(FOLLOWUP_INTERRUPT);
            this.setFollowupSoon(id, true);
        }
    }

    /** Removes a queued follow-up and puts it back in the composer, before any text there. */
    editFollowup(id: string): void {
        const key = this.activeKey;
        const queue = this.getFollowups(key);
        const followup = queue.find(f => f.id === id);
        if (!followup) {
            return;
        }
        this.setFollowups(key, queue.filter(f => f !== followup));
        this._composerDraft = this._composerDraft.trim().length > 0
            ? `${followup.text}\n\n${this._composerDraft}`
            : followup.text;
        this._composerPictures = [...(followup.pictures ?? []), ...this._composerPictures];
        this.saveCurrentDraftToMap();
        this.notify();
    }

    /** Runs the agent again after `turnId`, the failed last turn of the active thread. Replaces the
     *  turn if it produced nothing; otherwise keeps its partial output and continues after it. */
    async retry(turnId: string): Promise<void> {
        const threadId = this._activeThreadId;
        const failed = this._turns[this._turns.length - 1];
        if (threadId && !this.isThreadBusy(threadId) && failed?.id === turnId && failed.error) {
            const captured = this.captureRunSettings();
            const run = new AbortController();
            this.runs.set(threadId, run);
            this.notify();
            try {
                if (!failed.content && !failed.reasoning && !failed.toolCalls?.length) {
                    await this.store.truncateFrom(threadId, turnId);
                    if (this._activeThreadId === threadId) {
                        this._turns = this._turns.filter(turn => turn.id !== turnId);
                    }
                }
                await this.sendOnThread(threadId, [], captured, run);
            } finally {
                if (this.runs.get(threadId) === run) {
                    this.runs.delete(threadId);
                    this.notify();
                }
            }
        }
    }

    /**
     * Truncates the active thread from `turnId` onward and restores its text/pictures to composer.
     */
    async rewindTo(turnId: string): Promise<void> {
        const threadId = this._activeThreadId;
        if (!threadId || this.isThreadBusy(threadId)) {
            return;
        }

        const allTurns = await this.store.loadAllTurns(threadId);
        const idx = allTurns.findIndex(turn => turn.id === turnId);
        if (idx === -1) {
            return;
        }
        const removedIds = new Set(allTurns.slice(idx).map(turn => turn.id));
        await this.annotationWrites.get(threadId)?.catch(() => undefined);
        const removed = await this.store.truncateFrom(threadId, turnId);
        if (!removed) {
            return;
        }

        await this.changeThreadMeta(threadId, { contextTokens: findContextTokens(allTurns.slice(0, idx)) });
        this.cancelQuestionsForTurns(removedIds);

        const [win, annotations] = await Promise.all([
            this.store.loadWindow(threadId, { limit: this.windowSize }),
            this.loadAnnotations(threadId),
        ]);
        const draft = { text: removed.content, pictures: removed.pictures ?? [] };
        this.drafts.set(threadId, draft);
        const next = { ...annotations, draft };
        if (this._activeThreadId === threadId) {
            this._turns = win.turns;
            this._windowStartIndex = win.startIndex;
            this._hasEarlierTurns = win.hasEarlier;
            this._totalTurns = win.totalTurns;
            this._annotations = next;
            this.loadDraftIntoComposer(threadId);
            this._contextUsage = deriveContextUsage(win.turns, this.getMaxContext());
        }
        this.persistDrafts();
        await this.saveAnnotations(threadId, next);
        await this.refreshThreads();
        this.notify();
    }

    /** Renames a thread and locks it against automatic title overwrites. */
    async renameThread(id: string, title: string): Promise<void> {
        const trimmed = title.trim();
        if (!trimmed) {
            return;
        }
        await this.updateThreadMeta(id, { title: trimmed, titleManual: true });
    }

    /** Asks the workspace for the git branch of the working folder of thread `id`, and keeps it
     *  in the thread's `lastKnownBranch`. Does nothing if the workspace can't tell. */
    async refreshBranch(id: string): Promise<void> {
        const thread = this._threads.find(item => item.id === id);
        const getBranch = this._workspace?.getBranch?.bind(this._workspace);
        if (thread && getBranch) {
            try {
                const folder = thread.workingFolder;
                const branch = await getBranch(folder);
                await this.updateThreadMeta(id, meta => (
                    meta.workingFolder === folder && meta.lastKnownBranch !== branch
                        ? { lastKnownBranch: branch } : undefined
                ));
            } catch {
                // The branch is a nicety, e.g. for a tooltip, so failures to find it are ignored
            }
        }
    }

    /** Gets the URL of the icon of working folder `folder` (its favicon, as a data URL), or
     *  `undefined` if it has none or none is known yet. The first call for a folder looks for
     *  one, and notifies watchers if it finds one. */
    getFolderIconUrl(folder: string): string | undefined {
        if (!this.folderIcons.has(folder)) {
            this.folderIcons.set(folder, null);
            if (this._workspace?.mode === 'folder') {
                findFolderIconUrl(this._workspace, folder).then(url => {
                    if (url) {
                        this.folderIcons.set(folder, url);
                        this.notify();
                    }
                }, () => {
                    // The icon is a nicety, so failures to find it are ignored
                });
            }
        }
        return this.folderIcons.get(folder) ?? undefined;
    }

    /** Marks a thread as settled or active. */
    async setSettled(id: string, settled: boolean): Promise<void> {
        await this.updateThreadMeta(id, { settled });
    }

    /** Changes fields of the stored metadata of thread `id` after its earlier changes, e.g. for a
     *  `ThreadListPlugin`. */
    async updateThreadMeta(id: string, change: ThreadMetaChange): Promise<void> {
        if (await this.changeThreadMeta(id, change)) {
            await this.refreshThreads();
            this.notify();
        }
    }

    /** Changes the stored metadata of thread `id` after its earlier changes, without updating
     *  `threads`; returns whether it changed. */
    private async changeThreadMeta(id: string, change: ThreadMetaChange): Promise<boolean> {
        let isChanged = false;
        await queueWrite(this.metaWrites, id, async () => {
            const meta = await this.store.getThreadMeta(id);
            const changes = meta && (typeof change === 'function' ? change(meta) : change);
            if (meta && changes) {
                await this.store.saveThreadMeta({ ...meta, ...changes });
                isChanged = true;
            }
        });
        return isChanged;
    }

    /** Archives or unarchives a thread. */
    async archiveThread(id: string, archived: boolean): Promise<void> {
        await this.updateThreadMeta(id, { archived });
        if (archived && !this._showArchived && this._activeThreadId === id) {
            if (this._threads.length > 0) {
                await this.selectThreadCore(this._threads[0].id);
            } else {
                this.resetActiveThreadState();
                this.notify();
            }
            return;
        }
        this.notify();
    }

    /** Deletes a thread unless it is currently generating. */
    async deleteThread(id: string): Promise<void> {
        if (this.isThreadBusy(id)) {
            return;
        }
        const allTurns = await this.store.loadAllTurns(id);
        this.cancelQuestionsForTurns(new Set(allTurns.map(turn => turn.id)));
        for (const harness of this._harnesses) {
            const key = makeSessionKey(id, harness.id);
            void this.sessions.get(key)?.close?.();
            this.sessions.delete(key);
        }
        this.killTerminals(id);
        this.panels.delete(id);
        this.followupQueues.delete(id);
        this.drafts.delete(id);
        this.history = this.history.filter(key => key !== id);
        this.persistDrafts();

        await Promise.allSettled([this.annotationWrites.get(id), this.metaWrites.get(id)]);
        await this.store.deleteThread(id);
        for (const subagent of this.getSubagents(id)) {
            this.subagentMetas.delete(subagent.id);
            this.subagentTurns.delete(subagent.id);
            this.liveTurns.delete(subagent.id);
            await queueWrite(this.subagentWrites, subagent.id, () => this.store.deleteThread(subagent.id));
        }
        await this.refreshThreads();
        if (this._activeThreadId === id) {
            if (this._threads.length > 0) {
                await this.selectThreadCore(this._threads[0].id);
            } else {
                this.resetActiveThreadState();
                this.notify();
            }
            return;
        }
        this.notify();
    }

    /** Sets the harness and model for future prompts (`undefined` for the harness's default model)
     *  and the model's default effort level (`getDefaultEffort`). */
    setModel(model: string | undefined, harnessId = this._harnessId): void {
        this.findHarness(harnessId);
        this._harnessId = harnessId;
        this._model = model;
        this._effort = undefined;
        this._contextUsage = { ...this._contextUsage, maxTokens: this.getMaxContext() };
        this.notify();
    }

    /** Number of subagents running in the selected conversation, which `stop` also stops. */
    get runningSubagents(): number {
        return this.findRunningSubagents().length;
    }

    /** Gets the subagents' conversations for `parentId`, oldest first. */
    getSubagents(parentId: string): readonly ThreadMeta[] {
        return [...this.subagentMetas.values()]
            .filter(meta => meta.parentId === parentId)
            .sort((a, b) => a.createdAt - b.createdAt);
    }

    /** Gets a subagent's conversation by `SubagentRecord.threadId`. */
    getSubagent(threadId: string): ThreadMeta | undefined {
        return this.subagentMetas.get(threadId);
    }

    /** Gets a subagent's turns after `loadSubagentTurns` has loaded them. */
    getSubagentTurns(threadId: string): readonly ChatTurn[] | undefined {
        return this.subagentTurns.get(threadId);
    }

    /** Loads the turns of a subagent's conversation for `getSubagentTurns`, which then follows it. */
    async loadSubagentTurns(threadId: string): Promise<void> {
        await queueWrite(this.subagentWrites, threadId, async () => {
            const turns = await this.store.loadAllTurns(threadId);
            const live = this.liveTurns.get(threadId);
            this.subagentTurns.set(threadId, live ? replaceTurn(turns, live) : turns);
        });
        this.notify();
    }

    /** Shows a subagent's conversation in a tab of its parent conversation's right panel, selecting
     *  the parent first. */
    async openSubagent(threadId: string): Promise<void> {
        const meta = this.subagentMetas.get(threadId);
        if (!meta?.parentId) {
            return;
        }
        if (this._activeThreadId !== meta.parentId) {
            await this.selectThread(meta.parentId);
        }
        this.openPanelTab({ id: `subagent:${threadId}`, kind: 'subagent', title: meta.title, data: { threadId } },
            meta.parentId);
    }

    /** Stops one running subagent (`SubagentRecord.id`) in the selected conversation. */
    stopAgent(agentId: string): void {
        const threadId = this._activeThreadId;
        if (threadId) {
            for (const harness of this._harnesses) {
                this.sessions.get(makeSessionKey(threadId, harness.id))?.stopAgent?.(agentId);
            }
        }
    }

    /** Sets the effort level for future prompts of this conversation (`undefined`: the model's
     *  `getDefaultEffort`). */
    setEffort(effort: EffortLevel | undefined): void {
        this._effort = effort;
        this.notify();
    }

    /** Lists distinct folders from the current and historical turns of all surviving threads. */
    async listWorkingFolders(): Promise<string[]> {
        const threads = await this.store.listThreads({ includeArchived: true });
        const folders = new Set([this._workingFolder, this.initialFolder]);
        for (const thread of threads) {
            folders.add(thread.workingFolder);
            for (const folder of thread.usedFolders ?? []) {
                folders.add(folder);
            }
            if (!thread.usedFolders) {
                for (const turn of await this.store.loadAllTurns(thread.id)) {
                    folders.add(turn.workingFolder);
                }
            }
        }
        return [...folders].filter((folder): folder is string => Boolean(folder));
    }

    /** Sets the working folder for future prompts. */
    setWorkingFolder(folder: string | undefined): void {
        this._workingFolder = folder;
        if (this._activeThreadId) {
            void this.changeThreadMeta(this._activeThreadId, { workingFolder: folder }).catch(() => undefined);
        }
        this.notify();
    }

    /** Enables or disables automatic thread titling. */
    setAutoTitle(enabled: boolean): void {
        this._autoTitleEnabled = enabled;
        this.setSetting('autoTitle', enabled);
    }

    /** Sets whether `ThreadList` groups conversations under their working folders. */
    setGroupByFolder(enabled: boolean): void {
        this._groupByFolder = enabled;
        this.setSetting('groupByFolder', enabled);
    }

    /** Gets the setting `key`, or `fallback` if it is unset or has a different type. */
    getSetting<T extends SettingValue>(key: string, fallback: T): WidenedSetting<T> {
        const value = this.settings[key];
        return (typeof value === typeof fallback ? value : fallback) as WidenedSetting<T>;
    }

    /** Sets the setting `key`, saving it if `settingsStorageKey` allows. */
    setSetting(key: string, value: SettingValue): void {
        this.settings[key] = value;
        if (this.settingsStorageKey && typeof localStorage !== 'undefined') {
            try {
                localStorage.setItem(this.settingsStorageKey, JSON.stringify(this.settings));
            } catch {
                // Settings still apply until the page is reloaded
            }
        }
        this.notify();
    }

    /** Searches stored threads and updates `searchHits`. */
    async setSearchQuery(q: string): Promise<void> {
        this._searchQuery = q;
        if (!q.trim()) {
            this._searchHits = [];
            this.notify();
            return;
        }
        const hits = await this.store.searchThreads(q, { includeArchived: this._showArchived });
        if (this._searchQuery !== q) {
            return;
        }
        this._searchHits = hits;
        this.notify();
    }

    /** Toggles whether archived threads are included in `threads` and `searchHits`. */
    async setShowArchived(show: boolean): Promise<void> {
        this._showArchived = show;
        this.setSetting('showArchived', show);
        await this.refreshThreads();
        const query = this._searchQuery;
        if (query.trim()) {
            const hits = await this.store.searchThreads(query, {
                includeArchived: show,
            });
            if (this._searchQuery === query && this._showArchived === show) {
                this._searchHits = hits;
            }
        }
        this.notify();
    }

    /** Submits a user answer to a pending blocking or non-blocking `ask_user` question. */
    async answerQuestion(
        questionId: string,
        answer: string,
        selectedOptions?: string[],
    ): Promise<void> {
        const entry = this.pendingQuestions.get(questionId);
        if (!entry || entry.record.status !== 'pending') {
            return;
        }
        this.clearQuestionEntry(questionId, entry);

        entry.record.status = 'answered';
        entry.record.answer = answer;
        if (selectedOptions) {
            entry.record.selectedOptions = [...selectedOptions];
        }
        entry.record.answeredAt = Date.now();
        await this.persistQuestionUpdate(entry.threadId, entry.turnId, entry.record);

        if (!entry.async) {
            entry.resolve?.({ ...entry.record });
            return;
        }

        const delivery = formatAsyncQuestionDelivery(entry.record);
        await this.deliverAsyncQuestionOutcome(entry.threadId, delivery);
    }

    /** Ends the terminals of conversation `key`, which is going away. */
    private killTerminals(key: string): void {
        const panel = this.panels.get(key);
        const ids = panel?.tabs.filter(tab => tab.kind === 'terminal').map(tab => tab.id) ?? [];
        // A saved conversation's tray terminal may still run even if this page has never shown it
        const trayId = panel?.trayTerminalId ?? (isNewConversationKey(key) ? undefined : `${key}:terminal`);
        for (const id of trayId ? [...ids, trayId] : ids) {
            this.terminalInputs.delete(id);
            this._terminals?.kill(id);
        }
    }

    private getPanel(id = this.activeKey): PanelState {
        let panel = this.panels.get(id);
        if (!panel) {
            panel = { tabs: [], open: false };
            this.panels.set(id, panel);
        }
        return panel;
    }

    /** Opens or focuses a tab in the conversation that owns it. */
    openPanelTab(tab: PanelTab, threadId = this.activeKey): void {
        const panel = this.getPanel(threadId);
        const existing = panel.tabs.some(item => item.id === tab.id);
        panel.tabs = existing ? panel.tabs.map(item => item.id === tab.id ? tab : item) : [...panel.tabs, tab];
        panel.active = tab.id;
        panel.open = true;
        this.notify();
    }

    /** Closes a tab in the right panel. */
    closePanelTab(tabId: string): void {
        this.terminalInputs.delete(tabId);
        if (this.getPanel().tabs.some(tab => tab.id === tabId && tab.kind === 'terminal')) {
            this._terminals?.kill(tabId);
        }
        const next = this.getPanel().tabs.filter(tab => tab.id !== tabId);
        this.getPanel().tabs = next;
        if (this.getPanel().active === tabId) {
            this.getPanel().active = next[next.length - 1]?.id;
        }
        if (next.length === 0) {
            this.getPanel().open = false;
        }
        this.notify();
    }

    /** Focuses an existing tab in the right panel. */
    selectPanelTab(tabId: string): void {
        if (!this.getPanel().tabs.some(tab => tab.id === tabId)) {
            return;
        }
        this.getPanel().active = tabId;
        this.getPanel().open = true;
        this.notify();
    }

    /** Opens or collapses the right panel without closing tabs. */
    setRightPanelOpen(open: boolean): void {
        this.getPanel().open = open;
        this.notify();
    }

    /** Whether the selected conversation's BottomTray, which holds its terminal, is open. */
    get bottomTrayOpen(): boolean {
        return !!this.getPanel().trayOpen;
    }

    /** Opens or hides the BottomTray; its terminal keeps running while hidden. */
    setBottomTrayOpen(open: boolean): void {
        this.getPanel().trayOpen = open;
        this.notify();
    }

    /** Gets a stable id for the selected conversation's BottomTray terminal, allocating it if needed. */
    get trayTerminalId(): string {
        const panel = this.getPanel();
        // Unsent conversations reuse their draft key after sending, so their shells need unique ids
        panel.trayTerminalId ??= this._activeThreadId ? `${this._activeThreadId}:terminal` : makeId('terminal');
        return panel.trayTerminalId;
    }

    /** Opens a new terminal in a right-panel tab (whose id names the terminal), and types `input`
     *  into it once it starts, e.g. `"codex login\r"`. */
    openTerminalTab(title = t('Terminal'), input?: string): void {
        const id = makeId('terminal');
        if (input) {
            this.terminalInputs.set(id, input);
        }
        this.openPanelTab({ id, kind: 'terminal', title, workingFolder: this.workingFolder });
    }

    /** Gets and forgets what `openTerminalTab` would type into terminal `id`. */
    takeTerminalInput(id: string): string | undefined {
        const input = this.terminalInputs.get(id);
        this.terminalInputs.delete(id);
        return input;
    }

    /** Updates out-of-band styling for a rendered block on the active thread. */
    async setBlockAnnotation(
        turnId: string,
        blockKey: string,
        patch: Partial<BlockAnnotation>,
    ): Promise<void> {
        const key = `${turnId}:${blockKey}`;
        const merged: BlockAnnotation = { ...this._annotations.blocks[key], ...patch };
        const nextBlocks = { ...this._annotations.blocks };
        if (merged.collapsed === undefined && !merged.size && !merged.highlight && !merged.wordWrap) {
            delete nextBlocks[key];
        } else {
            nextBlocks[key] = merged;
        }
        this._annotations = { ...this._annotations, blocks: nextBlocks };
        await this.persistActiveAnnotations();
        this.notify();
    }

    /** Adds a margin note attached to a block on the active thread. */
    async addMarginNote(turnId: string, blockKey: string, text: string): Promise<MarginNote> {
        const note: MarginNote = {
            id: makeId('note'),
            turnId,
            blockKey,
            text,
            createdAt: Date.now(),
        };
        this._annotations = {
            ...this._annotations,
            notes: [...this._annotations.notes, note],
        };
        await this.persistActiveAnnotations();
        this.notify();
        return note;
    }

    /** Updates the text of an existing margin note on the active thread. */
    async updateMarginNote(noteId: string, text: string): Promise<void> {
        const nextNotes = this._annotations.notes.map(note => (
            note.id === noteId ? { ...note, text } : note
        ));
        this._annotations = { ...this._annotations, notes: nextNotes };
        await this.persistActiveAnnotations();
        this.notify();
    }

    /** Deletes a margin note on the active thread. */
    async deleteMarginNote(noteId: string): Promise<void> {
        const nextNotes = this._annotations.notes.filter(note => note.id !== noteId);
        this._annotations = { ...this._annotations, notes: nextNotes };
        await this.persistActiveAnnotations();
        this.notify();
    }

    /** Appends a margin note's text to the composer draft and marks it as copied. */
    async copyNoteToComposer(noteId: string): Promise<void> {
        const note = this._annotations.notes.find(item => item.id === noteId);
        if (!note) {
            return;
        }
        this._composerDraft = this._composerDraft.trim().length > 0
            ? `${this._composerDraft}\n\n${note.text}`
            : note.text;
        this.saveCurrentDraftToMap();
        this._annotations = {
            ...this._annotations,
            notes: this._annotations.notes.map(item => (
                item.id === noteId ? { ...item, copiedToChat: true } : item
            )),
        };
        await this.persistActiveAnnotations();
        this.notify();
    }

    /** Sets the current composer draft text and persists it per thread (or new-conversation draft). */
    setComposerDraft(text: string): void {
        this._composerDraft = text;
        this.saveCurrentDraftToMap();
        this.notify();
    }

    /** Sets the current composer attached pictures and persists them per thread. */
    setComposerPictures(pics: readonly ImageAttachment[]): void {
        this._composerPictures = [...pics];
        this.saveCurrentDraftToMap();
        this.notify();
    }

    /** Remembers the selected conversation for `goBack`, unless `nextKey` selects it again. */
    private recordHistory(nextKey?: string): void {
        if (nextKey !== this.activeKey) {
            this.history.push(this.activeKey);
        }
    }

    private makeMeta(id: string, title: string, type: string | undefined): ThreadMeta {
        const now = Date.now();
        return {
            id, title, type, createdAt: now, updatedAt: now, workingFolder: this._workingFolder, usedFolders: [],
            turnCount: 0,
        };
    }

    private captureRunSettings(overrides?: SendOverrides): CapturedRunSettings {
        const harness = overrides?.harness ?? this._harnessId;
        const isChosenHarness = harness === this._harnessId;
        const model = overrides?.model ?? (isChosenHarness ? this.model : this.getDefaultModel(harness));
        const isChosenModel = isChosenHarness && model === this.model;
        return {
            harness,
            model,
            effort: overrides?.effort ?? (isChosenModel ? this.effort : this.getDefaultEffort(harness, model)),
            workingFolder: overrides?.workingFolder ?? this._workingFolder,
            temperature: overrides?.temperature ?? this.defaultTemperature,
            maxTokens: overrides?.maxTokens ?? this.defaultMaxTokens,
        };
    }

    private clearComposer(): void {
        this._composerDraft = '';
        this._composerPictures = [];
        this.saveCurrentDraftToMap();
    }

    private queueFollowup(
        text: string,
        pictures: ImageAttachment[] | undefined,
        captured: CapturedRunSettings,
    ): void {
        const key = this.activeKey;
        const soon = this._followupMode !== 'queue';
        const followup: FollowupEntry = { id: makeId('followup'), text, pictures, soon, captured };
        this.setFollowups(key, [...this.getFollowups(key), followup]);
        this.clearComposer();
        if (this._followupMode === 'now') {
            this.interruptWithFollowup(followup.id);
        }
    }

    private getFollowups(key: string): readonly FollowupEntry[] {
        return this.followupQueues.get(key) ?? NO_FOLLOWUPS;
    }

    private setFollowups(key: string, queue: readonly FollowupEntry[]): void {
        if (queue.length > 0) {
            this.followupQueues.set(key, queue);
        } else {
            this.followupQueues.delete(key);
        }
        this.notify();
    }

    /** Removes and returns the queued follow-ups due for delivery. */
    private takeFollowups(key: string, soonOnly: boolean): FollowupEntry[] {
        const queue = this.getFollowups(key);
        const taken = queue.filter(f => f.soon || !soonOnly);
        this.setFollowups(key, queue.filter(f => !taken.includes(f)));
        return taken;
    }

    private hasSoonFollowups(key: string): boolean {
        return this.getFollowups(key).some(f => f.soon);
    }

    private loadDraftIntoComposer(key: string): void {
        const entry = this.drafts.get(key);
        this._composerDraft = entry?.text ?? '';
        this._composerPictures = entry ? [...entry.pictures] : [];
    }

    private saveCurrentDraftToMap(): void {
        const key = this.activeKey;
        if (this._composerDraft.length > 0 || this._composerPictures.length > 0) {
            this.drafts.set(key, {
                text: this._composerDraft,
                pictures: [...this._composerPictures],
            });
        } else {
            this.drafts.delete(key);
        }
        if (this._activeThreadId) {
            this._annotations = { ...this._annotations, draft: this.drafts.get(key) };
            void this.persistActiveAnnotations().catch(() => this.persistDrafts(key));
        }
        this.persistDrafts(key);
    }

    private loadPersistedDrafts(): void {
        if (!this.draftStorageKey || typeof localStorage === 'undefined') {
            return;
        }
        try {
            const raw = localStorage.getItem(this.draftStorageKey);
            if (!raw) {
                return;
            }
            const parsed = JSON.parse(raw) as {
                activeKey?: string;
                entries?: Record<string, { text?: string; pictures?: ImageAttachment[] }>;
            };
            if (parsed.activeKey && isNewConversationKey(parsed.activeKey)) {
                this._newConversationKey = parsed.activeKey;
                this.preferNewOnInit = true;
            }
            if (parsed.entries && typeof parsed.entries === 'object') {
                for (const [key, entry] of Object.entries(parsed.entries)) {
                    const text = typeof entry?.text === 'string' ? entry.text : '';
                    const pictures = Array.isArray(entry?.pictures) ? entry.pictures : [];
                    if (text.trim().length > 0 || pictures.length > 0) {
                        this.drafts.set(key, { text, pictures });
                    }
                }
            }
        } catch { /* ignore corrupt or unavailable storage */ }
    }

    private persistDrafts(activeKey?: string): void {
        if (!this.draftStorageKey || typeof localStorage === 'undefined') {
            return;
        }
        const entries: Record<string, { text: string; pictures: ImageAttachment[] }> = {};
        for (const [key, val] of this.drafts.entries()) {
            entries[key] = val;
        }
        const payload = { activeKey: activeKey ?? this.activeKey, entries };
        try {
            localStorage.setItem(this.draftStorageKey, JSON.stringify(payload));
        } catch {
            // Quota fallback: keep draft text without pictures
            const textOnly: Record<string, { text: string; pictures: ImageAttachment[] }> = {};
            for (const [key, val] of this.drafts.entries()) {
                if (val.text.trim().length > 0) {
                    textOnly[key] = { text: val.text, pictures: [] };
                }
            }
            try {
                localStorage.setItem(this.draftStorageKey, JSON.stringify({
                    activeKey: payload.activeKey,
                    entries: textOnly,
                }));
            } catch { /* storage full or disabled */ }
        }
    }

    /** Cancels pending operations and disposes all registered plugins. */
    async dispose(): Promise<void> {
        for (const run of this.runs.values()) {
            run.abort(USER_STOP);
        }
        for (const [id, entry] of [...this.pendingQuestions.entries()]) {
            this.clearQuestionEntry(id, entry);
            if (entry.record.status === 'pending') {
                entry.record.status = 'cancelled';
                entry.resolve?.({ ...entry.record });
            }
        }
        await Promise.allSettled([...this.annotationWrites.values(), ...this.metaWrites.values()]);
        await Promise.allSettled([...this.sessions.values()].map(session => session.close?.()));
        for (const plugin of this._plugins) {
            await plugin.dispose?.();
        }
    }

    /** Appends `inputs` and runs turns, draining pending wakes before queued follow-ups.
     *  `wake`, when given, supplies the first assistant turn. */
    private async sendOnThread(
        threadId: string,
        inputs: readonly UserInput[],
        captured: CapturedRunSettings,
        run = new AbortController(),
        wake?: AgentWake,
    ): Promise<void> {
        this.runs.set(threadId, run);
        this.notify();
        try {
            do {
                const allTurns = inputs.length > 0
                    ? await this.appendUserTurns(threadId, inputs, captured)
                    : await this.store.loadAllTurns(threadId);
                const outcome = await this.runAgentTurn(threadId, allTurns, captured, run, wake);
                const next = this.pendingWakes.get(threadId)?.shift();
                if (outcome === 'interrupted' || (next && run.signal.aborted)) {
                    run = new AbortController();
                    this.runs.set(threadId, run);
                }
                // The agent's own turns already happened, so they come first, even after a Stop
                if (next) {
                    wake = next.wake;
                    inputs = makeNoticeInputs(wake);
                    captured = await this.captureThreadSettings(threadId, next.harnessId);
                    continue;
                }
                wake = undefined;
                const due = outcome === 'done' || outcome === 'interrupted'
                    ? this.takeFollowups(threadId, outcome === 'interrupted')
                    : [];
                inputs = due;
                captured = due[due.length - 1]?.captured ?? captured;
            } while (wake || inputs.length > 0);
        } finally {
            this.runs.delete(threadId);
            this.liveTurns.delete(threadId);
            if (threadId !== this._activeThreadId) {
                await this.updateThreadMeta(threadId, { unread: true });
            }
            this.notify();
        }
    }

    /** Saves `inputs` as user turns and returns all turns of the thread. */
    private async appendUserTurns(
        threadId: string,
        inputs: readonly UserInput[],
        captured: CapturedRunSettings,
    ): Promise<ChatTurn[]> {
        const existingTurns = await this.store.loadAllTurns(threadId);
        const isFirstUserPrompt = !existingTurns.some(turn => turn.role === 'user');
        const folderNote = inputs[0].sender ? undefined : makeFolderNote(existingTurns, captured.workingFolder);
        const userTurns = inputs.map((input, index): ChatTurn => ({
            id: makeId('turn'),
            role: 'user',
            sender: input.sender,
            content: index === 0 && folderNote ? `${folderNote}\n\n${input.text}` : input.text,
            pictures: input.pictures,
            harness: captured.harness,
            model: captured.model,
            effort: captured.effort,
            workingFolder: captured.workingFolder,
            createdAt: Date.now(),
        }));
        const allTurns = [...existingTurns, ...userTurns];
        await this.store.saveTurns(threadId, userTurns);
        await this.updateThreadMetaAfterTurns(threadId, allTurns, captured);

        if (this._activeThreadId === threadId) {
            for (const turn of userTurns) {
                this.syncTurnInWindow(threadId, turn);
            }
            this._totalTurns = allTurns.length;
        }
        await this.refreshThreads();
        this.notify();

        const text = inputs[0].text;
        if (isFirstUserPrompt && this._autoTitleEnabled && text.trim().length > 0 && !inputs[0].sender) {
            void this.runAutoTitle(threadId, text);
        }
        return allTurns;
    }

    private async runAgentTurn(
        threadId: string,
        priorTurns: readonly ChatTurn[],
        captured: CapturedRunSettings,
        abortController: AbortController,
        wake?: AgentWake,
    ): Promise<AgentTurnOutcome> {
        const assistantTurn: ChatTurn = {
            id: makeId('turn'),
            role: 'assistant',
            parts: [],
            content: '',
            harness: captured.harness,
            model: captured.model,
            effort: captured.effort,
            workingFolder: captured.workingFolder,
            createdAt: Date.now(),
        };

        this.liveTurns.set(threadId, assistantTurn);
        await this.store.saveTurns(threadId, [assistantTurn]);
        if (this._activeThreadId === threadId) {
            this.syncTurnInWindow(threadId, assistantTurn);
            this._totalTurns = priorTurns.length + 1;
        }
        this.notify();

        let stepStartedAt = performance.now();
        let isNewStep = false;
        try {
            const context = this.makeToolExecutionContext(threadId, assistantTurn, captured, abortController.signal);
            const notice = wake?.notice ? [priorTurns[priorTurns.length - 1].id] : [];
            const events = wake
                ? wake.run(context, [...notice, assistantTurn.id])
                : this.getSession(threadId, captured.harness).run({
                    history: priorTurns,
                    model: captured.model,
                    effort: captured.effort,
                    temperature: captured.temperature,
                    maxTokens: captured.maxTokens,
                    context,
                });
            for await (const event of events) {
                if (event.agentId !== undefined) {
                    this.applySubagentEvent(threadId, { ...event, agentId: event.agentId }, assistantTurn);
                    continue;
                }
                if (event.kind === 'step_end') {
                    stepStartedAt = performance.now();
                    isNewStep = true;
                    if (this.hasSoonFollowups(threadId)) {
                        abortController.abort(FOLLOWUP_INTERRUPT);
                    }
                    continue;
                }
                if (event.kind === 'content') {
                    if (isNewStep && assistantTurn.content.length > 0) {
                        assistantTurn.content += '\n\n';
                    }
                    isNewStep = false;
                }
                applyAgentEvent(assistantTurn, event);
                if (event.kind === 'metrics' && this._activeThreadId === threadId) {
                    this._contextUsage = deriveContextUsageFromMetrics(
                        event.metrics,
                        this.getMaxContext(),
                        this._contextUsage.usedTokens,
                    );
                }
                this.syncTurnInWindow(threadId, assistantTurn);
                this.notify();
                // Tools of a step always finish; a Send soon message waits for `step_end`.
                if (event.kind !== 'tool_end' && this.isFollowupDue(threadId, event, stepStartedAt)) {
                    abortController.abort(FOLLOWUP_INTERRUPT);
                }
            }
        } catch (err) {
            if (!abortController.signal.aborted) {
                assistantTurn.error = err instanceof Error ? err.message : String(err);
            }
        } finally {
            assistantTurn.completedAt = Date.now();
            // Subagents in the background outlive the turn
            for (const call of assistantTurn.toolCalls ?? []) {
                if (call.agent?.status === 'running' && !call.agent.background) {
                    this.applySubagentEvent(threadId, { kind: 'agent_end', agentId: call.agent.id, status: 'stopped' },
                        assistantTurn);
                }
            }
            finishRunningTools(assistantTurn);
            await this.store.saveTurns(threadId, [assistantTurn]);
            const updatedTurns = [...priorTurns, assistantTurn];
            await this.updateThreadMetaAfterTurns(threadId, updatedTurns, captured);
            this.syncTurnInWindow(threadId, assistantTurn);
            await this.refreshThreads();

            this.notify();
        }
        if (abortController.signal.aborted) {
            const isInterrupt = abortController.signal.reason === FOLLOWUP_INTERRUPT;
            return isInterrupt && !this.stoppedRuns.has(abortController) ? 'interrupted' : 'stopped';
        }
        return assistantTurn.error ? 'failed' : 'done';
    }

    /** Gets the session of `threadId` in the harness `harnessId`, opening it on first use. */
    private getSession(threadId: string, harnessId = this._harnessId): AgentSession {
        const key = makeSessionKey(threadId, harnessId);
        let session = this.sessions.get(key);
        if (!session) {
            session = this.findHarness(harnessId).openSession({
                threadId,
                systemPrompt: buildSystemPrompt(this._systemPrompt, this._plugins, this._workspace),
                tools: this._plugins.flatMap(plugin => plugin.tools),
                onEvent: event => {
                    if (event.agentId !== undefined) {
                        this.applySubagentEvent(threadId, { ...event, agentId: event.agentId },
                            this.liveTurns.get(threadId));
                    }
                },
                onWake: wake => this.acceptWake(threadId, harnessId, wake),
            });
            this.sessions.set(key, session);
        }
        return session;
    }

    /** Runs a turn the agent of `threadId` started on its own, once the conversation is idle. */
    private acceptWake(threadId: string, harnessId: string, wake: AgentWake): void {
        if (this.isThreadBusy(threadId)) {
            this.pendingWakes.set(threadId, [...this.pendingWakes.get(threadId) ?? [], { harnessId, wake }]);
            return;
        }
        // Busy at once, so that messages sent meanwhile wait for the turn
        const run = new AbortController();
        this.runs.set(threadId, run);
        const inputs = makeNoticeInputs(wake);
        void this.captureThreadSettings(threadId, harnessId)
            .then(captured => this.sendOnThread(threadId, inputs, captured, run, wake))
            .catch(() => {
                this.runs.delete(threadId);
                this.notify();
            });
    }

    /** Captures run settings from the thread's own harness, model, effort and folder, not those of
     *  the selected conversation, optionally with another harness. */
    private async captureThreadSettings(threadId: string, harnessId?: string): Promise<CapturedRunSettings> {
        const meta = await this.store.getThreadMeta(threadId);
        const harness = harnessId ?? meta?.harness;
        const isSameHarness = harness === meta?.harness;
        return {
            ...this.captureRunSettings(harness ? { harness } : undefined),
            ...isSameHarness && meta?.harness && { model: meta.model, effort: meta.effort },
            workingFolder: meta?.workingFolder,
        };
    }

    /** Records an event of a subagent of the conversation `parentId` in the subagent's own
     *  conversation, and its status on the tool call that started its run: in `parentTurn`, the
     *  parent's turn in progress, or else in a stored turn. */
    private applySubagentEvent(
        parentId: string,
        event: AgentEvent & { agentId: string },
        parentTurn: ChatTurn | undefined,
    ): void {
        const threadId = makeSubagentThreadId(parentId, event.agentId);
        if (event.kind === 'agent_start') {
            this.startSubagentRun(parentId, threadId, event, parentTurn);
        } else if (event.kind === 'agent_end') {
            const turn = this.liveTurns.get(threadId);
            if (turn) {
                this.liveTurns.delete(threadId);
                turn.completedAt = Date.now();
                finishRunningTools(turn);
                this.syncSubagentTurn(threadId, turn);
            }
            this.finishSubagentRun(parentId, threadId, event.status, parentTurn, turn);
        } else if (event.kind !== 'step_end') {
            const turn = this.liveTurns.get(threadId);
            if (turn) {
                applyAgentEvent(turn, event);
                this.syncSubagentTurn(threadId, turn);
            }
            const meta = this.subagentMetas.get(threadId);
            const contextTokens = event.kind === 'metrics' ? getContextTokens(event.metrics) : undefined;
            if (meta && contextTokens !== undefined) {
                // Saved when the run finishes
                this.subagentMetas.set(threadId, { ...meta, contextTokens });
            }
        }
        this.notify();
    }

    private startSubagentRun(
        parentId: string,
        threadId: string,
        event: Extract<AgentEvent, { kind: 'agent_start' }> & { agentId: string },
        parentTurn: ChatTurn | undefined,
    ): void {
        const { agentId, name, model, prompt, background } = event;
        const now = Date.now();
        const userTurn: ChatTurn | undefined = prompt === undefined
            ? undefined
            : { id: makeId('turn'), role: 'user', content: prompt, model, createdAt: now };
        const turn: ChatTurn = { id: makeId('turn'), role: 'assistant', parts: [], content: '', model, createdAt: now };
        const added = userTurn ? [userTurn, turn] : [turn];
        const previous = this.subagentMetas.get(threadId);
        const meta: ThreadMeta = {
            ...previous ?? this.makeMeta(threadId, name ?? t('Subagent'), undefined),
            parentId,
            agent: { id: agentId, name: name ?? previous?.agent?.name, model, status: 'running' },
            updatedAt: now,
            turnCount: (previous?.turnCount ?? 0) + added.length,
        };
        this.subagentMetas.set(threadId, meta);
        this.liveTurns.set(threadId, turn);
        const loaded = this.subagentTurns.get(threadId);
        if (loaded) {
            this.subagentTurns.set(threadId, [...loaded, ...added]);
        }
        void queueWrite(this.subagentWrites, threadId, async () => {
            await this.store.saveThreadMeta(meta);
            await this.store.saveTurns(threadId, added);
        }).catch(() => undefined);
        if (parentTurn) {
            const record = { id: agentId, threadId, name: meta.agent?.name, model, status: 'running' as const,
                background };
            parentTurn.toolCalls = parentTurn.toolCalls?.map(call => (call.id === event.parentToolCallId
                ? { ...call, agent: record }
                : call));
            this.syncTurnInWindow(parentId, parentTurn);
        }
    }

    /** Saves the subagent's status and its finished `turn`, and sets the status on the parent's
     *  tool call of its run. */
    private finishSubagentRun(
        parentId: string,
        threadId: string,
        status: SubagentStatus,
        parentTurn: ChatTurn | undefined,
        turn: ChatTurn | undefined,
    ): void {
        const previous = this.subagentMetas.get(threadId);
        if (!previous?.agent) {
            return;
        }
        const meta: ThreadMeta = {
            ...previous,
            agent: { ...previous.agent, status },
            updatedAt: Date.now(),
            preview: turn?.content ? derivePreviewFromTurns([turn]) : previous.preview,
        };
        this.subagentMetas.set(threadId, meta);
        const isRunOf = (call: ToolCallRecord) => call.agent?.threadId === threadId && call.agent.status === 'running';
        const setStatus = (call: ToolCallRecord): ToolCallRecord => (isRunOf(call) && call.agent
            ? { ...call, agent: { ...call.agent, status } }
            : call);
        const isInParentTurn = parentTurn?.toolCalls?.some(isRunOf);
        if (parentTurn && isInParentTurn) {
            parentTurn.toolCalls = parentTurn.toolCalls?.map(setStatus);
            this.syncTurnInWindow(parentId, parentTurn);
        }
        void queueWrite(this.subagentWrites, threadId, async () => {
            await this.store.saveThreadMeta(meta);
            if (turn) {
                await this.store.saveTurns(threadId, [turn]);
            }
            if (isInParentTurn && parentTurn?.completedAt !== undefined) {
                // A completion can arrive after the parent's final turn save, during its metadata write.
                await this.store.saveTurns(parentId, [parentTurn]);
            } else if (!isInParentTurn) {
                // The call is in an earlier turn of the parent, e.g. a background subagent's
                const changed = (await this.store.loadAllTurns(parentId))
                    .filter(item => item.toolCalls?.some(isRunOf))
                    .map(item => ({ ...item, toolCalls: item.toolCalls?.map(setStatus) }));
                await this.store.saveTurns(parentId, changed);
                if (this._activeThreadId === parentId) {
                    this._turns = this._turns.map(item => changed.find(next => next.id === item.id) ?? item);
                    this.notify();
                }
            }
        }).catch(() => undefined);
    }

    private syncSubagentTurn(threadId: string, turn: ChatTurn): void {
        // TODO: Persist live snapshots so a replacement browser retains events from before it connected.
        const loaded = this.subagentTurns.get(threadId);
        if (loaded) {
            this.subagentTurns.set(threadId, replaceTurn(loaded, turn));
        }
    }

    private findRunningSubagents(): string[] {
        const subagents = this._activeThreadId === undefined ? [] : this.getSubagents(this._activeThreadId);
        return subagents.flatMap(meta => (meta.agent?.status === 'running' ? [meta.agent.id] : []));
    }

    private findHarness(id: string): AgentHarness {
        const harness = this._harnesses.find(item => item.id === id);
        if (!harness) {
            throw new Error(`No harness has the id '${id}'.`);
        }
        return harness;
    }

    private isFollowupDue(threadId: string, event: AgentEvent, stepStartedAt: number): boolean {
        return this.hasSoonFollowups(threadId) && this.isFollowupPoint({
            event,
            elapsedMs: performance.now() - stepStartedAt,
            delayMs: this.followupDelayMs,
        });
    }

    private makeToolExecutionContext(
        threadId: string,
        assistantTurn: ChatTurn,
        captured: CapturedRunSettings,
        signal: AbortSignal,
    ): ToolExecutionContext {
        return {
            threadId,
            turnId: assistantTurn.id,
            workingFolder: captured.workingFolder,
            signal,
            workspace: this._workspace,
            openPanelTab: tab => this.openPanelTab(tab, threadId),
            emitHtmlLink: link => {
                const full: HtmlFileLink = { ...link, id: makeId('html') };
                assistantTurn.htmlLinks = [...(assistantTurn.htmlLinks ?? []), full];
                pushPart(assistantTurn, { kind: 'htmlLinks', index: assistantTurn.htmlLinks.length - 1 });
                this.syncTurnInWindow(threadId, assistantTurn);
                this.notify();
                return full;
            },
            emitInlineHtml: (html, title) => {
                const block: InlineHtmlBlock = { id: makeId('ihtml'), html, title };
                assistantTurn.inlineHtml = [...(assistantTurn.inlineHtml ?? []), block];
                pushPart(assistantTurn, { kind: 'inlineHtml', index: assistantTurn.inlineHtml.length - 1 });
                this.syncTurnInWindow(threadId, assistantTurn);
                this.notify();
                return block;
            },
            askUser: (input, questionSignal) => this.registerQuestion(threadId, assistantTurn, input,
                questionSignal ?? signal),
        };
    }

    private registerQuestion(
        threadId: string,
        assistantTurn: ChatTurn,
        input: Omit<QuestionRecord, 'id' | 'createdAt' | 'status'>,
        signal: AbortSignal,
    ): Promise<QuestionRecord> {
        const now = Date.now();
        const record: QuestionRecord = {
            ...input,
            id: makeId('q'),
            createdAt: now,
            status: 'pending',
        };
        assistantTurn.questions = [...(assistantTurn.questions ?? []), record];
        pushPart(assistantTurn, { kind: 'questions', index: assistantTurn.questions.length - 1 });
        this.syncTurnInWindow(threadId, assistantTurn);
        this.notify();
        void this.store.saveTurns(threadId, [assistantTurn]).catch(() => undefined);

        const timeoutDelay = record.expiresAt !== undefined
            ? Math.max(0, record.expiresAt - now)
            : undefined;

        if (record.async) {
            const entry: PendingQuestionEntry = {
                threadId,
                turnId: assistantTurn.id,
                record,
                async: true,
            };
            if (timeoutDelay !== undefined) {
                entry.timer = setTimeout(() => {
                    void this.handleQuestionTimeout(record.id);
                }, timeoutDelay);
            }
            this.pendingQuestions.set(record.id, entry);
            this.notify();
            return Promise.resolve({ ...record });
        }

        return new Promise<QuestionRecord>(resolve => {
            if (signal.aborted) {
                record.status = 'cancelled';
                void this.persistQuestionUpdate(threadId, assistantTurn.id, record);
                resolve({ ...record });
                return;
            }

            const entry: PendingQuestionEntry = {
                threadId,
                turnId: assistantTurn.id,
                record,
                async: false,
                resolve,
            };

            const onAbort = () => {
                if (record.status !== 'pending') {
                    return;
                }
                this.clearQuestionEntry(record.id, entry);
                record.status = 'cancelled';
                void this.persistQuestionUpdate(threadId, assistantTurn.id, record);
                resolve({ ...record });
            };
            signal.addEventListener('abort', onAbort, { once: true });
            entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort);

            if (timeoutDelay !== undefined) {
                entry.timer = setTimeout(() => {
                    void this.handleQuestionTimeout(record.id);
                }, timeoutDelay);
            }

            this.pendingQuestions.set(record.id, entry);
            this.notify();
        });
    }

    private async handleQuestionTimeout(questionId: string): Promise<void> {
        const entry = this.pendingQuestions.get(questionId);
        if (!entry || entry.record.status !== 'pending') {
            return;
        }
        this.clearQuestionEntry(questionId, entry);
        entry.record.status = 'timed_out';
        await this.persistQuestionUpdate(entry.threadId, entry.turnId, entry.record);

        if (!entry.async) {
            entry.resolve?.({ ...entry.record });
            return;
        }

        const delivery = formatAsyncQuestionDelivery(entry.record);
        await this.deliverAsyncQuestionOutcome(entry.threadId, delivery);
    }

    /** Sends the outcome of a non-blocking question as a user message, as Send soon does when
     *  the agent is busy. */
    private async deliverAsyncQuestionOutcome(threadId: string, deliveryText: string): Promise<void> {
        if (!await this.store.getThreadMeta(threadId)) {
            return;
        }
        const captured = await this.captureThreadSettings(threadId);
        if (this.isThreadBusy(threadId)) {
            const followup: FollowupEntry = { id: makeId('followup'), text: deliveryText, soon: true, captured };
            this.setFollowups(threadId, [...this.getFollowups(threadId), followup]);
            return;
        }
        await this.sendOnThread(threadId, [{ text: deliveryText }], captured);
    }

    private async persistQuestionUpdate(
        threadId: string,
        turnId: string,
        updatedRecord: QuestionRecord,
    ): Promise<void> {
        const allTurns = await this.store.loadAllTurns(threadId);
        const storedTurn = allTurns.find(turn => turn.id === turnId);
        if (storedTurn) {
            const existing = storedTurn.questions ?? [];
            const found = existing.some(q => q.id === updatedRecord.id);
            storedTurn.questions = found
                ? existing.map(q => (q.id === updatedRecord.id ? { ...updatedRecord } : q))
                : [...existing, { ...updatedRecord }];
            await this.store.saveTurns(threadId, [storedTurn]);
        }

        if (this._activeThreadId === threadId) {
            this._turns = this._turns.map(turn => {
                if (turn.id !== turnId) {
                    return turn;
                }
                const existing = turn.questions ?? [];
                const questions = existing.map(q => (
                    q.id === updatedRecord.id ? { ...updatedRecord } : q
                ));
                return { ...turn, questions };
            });
            this.notify();
        }
    }

    private async runAutoTitle(threadId: string, userPrompt: string): Promise<void> {
        try {
            const initialMeta = await this.store.getThreadMeta(threadId);
            if (!initialMeta || initialMeta.titleManual) {
                return;
            }

            const harness = [this.harness, ...this._harnesses].find(item => item.generateText);
            const rawTitle = await harness?.generateText?.({
                system: AUTO_TITLE_SYSTEM_PROMPT,
                prompt: userPrompt,
                maxTokens: 32,
            });
            const cleaned = cleanGeneratedTitle(rawTitle ?? '');
            if (!cleaned) {
                return;
            }

            await this.updateThreadMeta(threadId, meta => (meta.titleManual ? undefined : { title: cleaned }));
        } catch {
            // Auto-title failures are non-fatal and must never disrupt the active conversation.
        }
    }

    private async updateThreadMetaAfterTurns(
        threadId: string,
        turns: readonly ChatTurn[],
        { harness, model, effort, workingFolder }: CapturedRunSettings,
    ): Promise<void> {
        await this.changeThreadMeta(threadId, meta => ({
            harness,
            model,
            effort,
            contextTokens: findContextTokens(turns),
            updatedAt: Date.now(),
            turnCount: turns.length,
            preview: derivePreviewFromTurns(turns),
            usedFolders: [...new Set([
                ...(meta.usedFolders ?? []),
                ...turns.flatMap(turn => turn.workingFolder ? [turn.workingFolder] : []),
                ...(workingFolder ? [workingFolder] : []),
            ])],
        }));
    }

    private syncTurnInWindow(threadId: string, turn: ChatTurn): void {
        if (this._activeThreadId === threadId) {
            this._turns = replaceTurn(this._turns, turn);
        }
    }

    private async refreshThreads(): Promise<void> {
        const threads = await this.store.listThreads({ includeArchived: this._showArchived });
        this._threads = threads.filter(thread => thread.parentId === undefined);
        for (const thread of threads) {
            if (thread.parentId !== undefined && !this.subagentMetas.has(thread.id)) {
                this.subagentMetas.set(thread.id, thread);
                if (thread.agent?.status === 'running') {
                    const turns = await this.store.loadAllTurns(thread.id);
                    const turn = turns[turns.length - 1];
                    if (turn?.role === 'assistant' && turn.completedAt === undefined
                        && this.subagentMetas.get(thread.id) === thread) {
                        this.liveTurns.set(thread.id, turn);
                    }
                }
            }
        }
    }

    private async persistActiveAnnotations(): Promise<void> {
        if (!this._activeThreadId) {
            return;
        }
        await this.saveAnnotations(this._activeThreadId, this._annotations);
    }

    private async loadAnnotations(id: string): Promise<ThreadAnnotations> {
        await this.annotationWrites.get(id)?.catch(() => undefined);
        return this.store.loadAnnotations(id);
    }

    private saveAnnotations(id: string, annotations: ThreadAnnotations): Promise<void> {
        return queueWrite(this.annotationWrites, id, () => this.store.saveAnnotations(id, annotations));
    }

    private resetActiveThreadState(): void {
        this.selectSeq += 1;
        this._activeThreadId = undefined;
        this._activeType = DEFAULT_TYPE;
        this._effort = undefined;
        this.loadDraftIntoComposer(this._newConversationKey);
        this._turns = [];
        this._windowStartIndex = 0;
        this._hasEarlierTurns = false;
        this._totalTurns = 0;
        this._annotations = makeEmptyAnnotations();
        this._contextUsage = { usedTokens: 0, maxTokens: this.getMaxContext() };
    }

    private getMaxContext(): number | undefined {
        return this.capabilities.maxContext;
    }

    private clearQuestionEntry(questionId: string, entry: PendingQuestionEntry): void {
        this.pendingQuestions.delete(questionId);
        if (entry.timer !== undefined) {
            clearTimeout(entry.timer);
            entry.timer = undefined;
        }
        entry.cleanupAbort?.();
        entry.cleanupAbort = undefined;
        this.notify();
    }

    private cancelQuestionsForTurns(turnIds: ReadonlySet<string>): void {
        for (const [id, entry] of [...this.pendingQuestions.entries()]) {
            if (!turnIds.has(entry.turnId)) {
                continue;
            }
            this.clearQuestionEntry(id, entry);
            entry.record.status = 'cancelled';
            entry.resolve?.({ ...entry.record });
        }
    }
}

/** Default `isFollowupPoint`: once the response is `delayMs` old, a finished thought or a newline
 *  in the reply. */
export function isDefaultFollowupPoint(ctx: FollowupPointContext): boolean {
    const { event } = ctx;
    return ctx.elapsedMs >= ctx.delayMs
        && (event.kind === 'reasoning_end' || (event.kind === 'content' && event.text.includes('\n')));
}

/** Whether `key` names an unsent new conversation rather than a thread. */
function isNewConversationKey(key: string): boolean {
    return key.startsWith(NEW_CONVERSATION_KEY);
}

function moveEntry<T>(map: Map<string, T>, from: string, to: string): void {
    const entry = map.get(from);
    if (entry !== undefined) {
        map.set(to, entry);
        map.delete(from);
    }
}

function recordTextPart(turn: ChatTurn, kind: 'content' | 'reasoning', length: number): void {
    const end = turn[kind]?.length ?? 0;
    const last = turn.parts?.at(-1);
    if (last?.kind === kind) {
        last.end = end;
    } else {
        pushPart(turn, { kind, start: end - length, end });
    }
}

/** Records an event of the main agent on its `turn`. */
function applyAgentEvent(turn: ChatTurn, event: AgentEvent): void {
    if (event.kind === 'content' || event.kind === 'reasoning') {
        const kind = event.kind === 'content' ? 'content' : 'reasoning';
        turn[kind] = (turn[kind] ?? '') + event.text;
        recordTextPart(turn, kind, event.text.length);
    } else if (event.kind === 'tool_start') {
        const { id, name, arguments: args } = event;
        turn.toolCalls = [...(turn.toolCalls ?? []), { id, name, arguments: args, running: true }];
        pushPart(turn, { kind: 'toolCalls', index: turn.toolCalls.length - 1 });
    } else if (event.kind === 'tool_end') {
        turn.toolCalls = turn.toolCalls?.map(item => (
            item.id === event.id ? { ...item, running: false, result: event.result } : item
        ));
    } else if (event.kind === 'tool_discard') {
        removeToolCall(turn, event.id);
    } else if (event.kind === 'metrics') {
        turn.metrics = addResponseMetrics(turn.metrics, event.metrics);
    } else if (event.kind === 'notice') {
        turn.notice = event.text;
    }
}

/** Ends the tool calls of a finished `turn` that never reported a result. */
function finishRunningTools(turn: ChatTurn): void {
    turn.toolCalls = turn.toolCalls?.map(call => (call.running
        ? { ...call, running: false, result: call.result ?? { ok: false, text: t('Ended without a result.') } }
        : call));
}

/** Tells the agent that the user's message is for another folder than the user's previous one,
 *  since harnesses keep their sessions when the folder changes. Clearing the folder sends no note,
 *  though the harness then uses its own default folder, because the chat doesn't know which one
 *  that is. */
function makeFolderNote(turns: readonly ChatTurn[], folder: string | undefined): string | undefined {
    const previous = turns.findLast(turn => turn.role === 'user' && !turn.sender);
    return previous && folder && previous.workingFolder !== folder
        ? `Please start working in this folder instead: ${folder}`
        : undefined;
}

/** The user turn that says what woke the agent for `wake`, if anything. */
function makeNoticeInputs(wake: AgentWake): UserInput[] {
    return wake.notice ? [{ text: wake.notice, sender: 'harness' }] : [];
}

/** Gets the id of the conversation of the subagent `agentId` of the conversation `parentId`, which
 *  stays the same across the subagent's runs. */
function makeSubagentThreadId(parentId: string, agentId: string): string {
    return `${parentId}--${agentId.replace(/[^\w-]/g, '_')}`;
}

/** Copies `turns` with `turn` in place of the turn of the same id, or else at the end. */
function replaceTurn(turns: readonly ChatTurn[], turn: ChatTurn): ChatTurn[] {
    const copy = { ...turn };
    return turns.some(item => item.id === turn.id)
        ? turns.map(item => (item.id === turn.id ? copy : item))
        : [...turns, copy];
}

function pushPart(turn: ChatTurn, part: TurnPart): void {
    turn.parts?.push({ ...part, at: Date.now() });
}

function removeToolCall(turn: ChatTurn, id: string): void {
    const index = turn.toolCalls?.findIndex(call => call.id === id) ?? -1;
    if (index < 0) {
        return;
    }
    turn.toolCalls = turn.toolCalls?.filter(call => call.id !== id);
    turn.parts = turn.parts
        ?.filter(part => part.kind !== 'toolCalls' || part.index !== index)
        .map(part => (part.kind === 'toolCalls' && part.index > index ? { ...part, index: part.index - 1 } : part));
}

function formatAsyncQuestionDelivery(record: QuestionRecord): string {
    if (record.status === 'timed_out') {
        return `[Question "${record.question}" timed out without an answer]`;
    }
    const parts: string[] = [];
    if (record.selectedOptions && record.selectedOptions.length > 0) {
        parts.push(record.selectedOptions.join(', '));
    }
    if (record.answer && record.answer.trim().length > 0) {
        parts.push(record.answer.trim());
    }
    const response = parts.join(' — ') || '(empty)';
    return `[User answered question "${record.question}"]: ${response}`;
}

function resolveHarnesses(options: ChatControllerOptions): readonly AgentHarness[] {
    const harnesses = options.provider
        ? [makeApiHarness(options.provider), ...options.harnesses ?? []]
        : options.harnesses ?? [];
    if (harnesses.length === 0) {
        throw new Error('ChatController requires harnesses or a provider.');
    }
    if (new Set(harnesses.map(harness => harness.id)).size < harnesses.length) {
        throw new Error('ChatController harnesses need distinct ids.');
    }
    return harnesses;
}

function makeSessionKey(threadId: string, harnessId: string): string {
    return `${harnessId}\n${threadId}`;
}

/** Runs `write` after the earlier writes of `id` in `writes`, so that they don't interleave. */
async function queueWrite(writes: Map<string, Promise<void>>, id: string, write: () => Promise<void>): Promise<void> {
    const previous = writes.get(id);
    const current = previous ? previous.catch(() => undefined).then(write) : write();
    writes.set(id, current);
    try {
        await current;
    } finally {
        if (writes.get(id) === current) {
            writes.delete(id);
        }
    }
}

function makeModelSettingKey(name: string, harnessId: string, model: string | undefined): string {
    return `${name}:${harnessId}:${model ?? ''}`;
}

function loadSettings(storageKey: string | false): Record<string, unknown> {
    if (storageKey && typeof localStorage !== 'undefined') {
        try {
            const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return { ...parsed };
            }
        } catch {
            // Ignore unreadable settings
        }
    }
    return {};
}

/** Parses a saved `FollowupMode`, defaulting to `'queue'`. */
export function parseFollowupMode(value: string): FollowupMode {
    return value === 'soon' || value === 'now' ? value : 'queue';
}

function resolveInitialAutoTitle(
    mode: 'auto' | boolean = true,
    harness: AgentHarness,
): boolean {
    if (typeof mode === 'boolean') {
        return mode;
    }
    const maxConcurrency = harness.getCapabilities?.().maxConcurrency ?? 1;
    return maxConcurrency > 1;
}

function findFirstWorkspace(plugins: readonly ToolPlugin[]): WorkspaceAdapter | undefined {
    for (const plugin of plugins) {
        if (plugin.workspace) {
            return plugin.workspace;
        }
    }
    return undefined;
}

function deriveContextUsage(turns: readonly ChatTurn[], maxContext: number | undefined): ContextUsage {
    return { usedTokens: findContextTokens(turns) ?? 0, maxTokens: maxContext };
}

/** Finds the tokens used in context after the latest turn with token counts. */
function findContextTokens(turns: readonly ChatTurn[]): number | undefined {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
        const metrics = turns[i].metrics;
        const tokens = metrics && getContextTokens(metrics);
        if (tokens !== undefined) {
            return tokens;
        }
    }
    return undefined;
}

function deriveContextUsageFromMetrics(
    metrics: TurnMetrics,
    maxContext: number | undefined,
    fallbackUsed: number,
): ContextUsage {
    return { usedTokens: getContextTokens(metrics) ?? fallbackUsed, maxTokens: maxContext };
}

/** Adds the metrics of one model response to the totals of the turn it belongs to. */
function addResponseMetrics(turnMetrics: TurnMetrics | undefined, response: TurnMetrics): TurnMetrics {
    const contextTokens = getContextTokens(response) ?? turnMetrics?.contextTokens;
    if (!turnMetrics) {
        return { ...response, contextTokens };
    }
    const outputTokens = addIfDefined(turnMetrics.outputTokens, response.outputTokens);
    // Decode time is only known for the turn if it's known for every token
    const decodeMs = isDecodeTimed(turnMetrics) && isDecodeTimed(response)
        ? addIfDefined(turnMetrics.decodeMs, response.decodeMs)
        : undefined;
    return {
        ...response,
        outputTokens,
        promptMs: addIfDefined(turnMetrics.promptMs, response.promptMs),
        decodeMs,
        tokensPerSecond: decodeMs && outputTokens !== undefined
            ? outputTokens / (decodeMs / 1000)
            : response.tokensPerSecond,
        contextTokens,
    };
}

function isDecodeTimed(metrics: TurnMetrics): boolean {
    return metrics.outputTokens !== undefined && metrics.decodeMs !== undefined;
}

function getContextTokens(metrics: TurnMetrics): number | undefined {
    if (metrics.contextTokens !== undefined) {
        return metrics.contextTokens;
    }
    const hasTokens = metrics.promptTokens !== undefined || metrics.outputTokens !== undefined;
    return hasTokens ? (metrics.promptTokens ?? 0) + (metrics.outputTokens ?? 0) : undefined;
}

function addIfDefined(a: number | undefined, b: number | undefined): number | undefined {
    return a === undefined ? b : a + (b ?? 0);
}

function cleanGeneratedTitle(raw: string): string {
    const firstLine = raw
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line.length > 0);
    if (!firstLine) {
        return '';
    }
    const unquoted = firstLine.replace(/^["'`]+|["'`]+$/g, '').trim();
    return unquoted.length > 80 ? `${unquoted.slice(0, 80).trim()}…` : unquoted;
}

/** Makes a conversation title from the first line of `prompt`, cut at a word near 50
 *  characters. */
function makePromptTitle(prompt: string): string | undefined {
    const firstLine = prompt.trim().split(/\r?\n/, 1)[0].replace(/\s+/g, ' ');
    if (firstLine.length <= PROMPT_TITLE_LENGTH) {
        return firstLine || undefined;
    }
    const cut = firstLine.slice(0, PROMPT_TITLE_LENGTH);
    const lastSpace = cut.lastIndexOf(' ');
    return `${lastSpace > PROMPT_TITLE_LENGTH / 2 ? cut.slice(0, lastSpace) : cut}…`;
}

let idCounter = 0;

function makeId(prefix: string): string {
    idCounter += 1;
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}_${idCounter}_${rand}`;
}
