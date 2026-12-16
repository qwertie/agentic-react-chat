import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentChat } from '../components/AgentChat.js';
import { Composer } from '../components/Composer.js';
import { SettingsView } from '../components/SettingsView.js';
import { ThreadList } from '../components/ThreadList.js';
import { ChatController } from '../core/ChatController.js';
import { makeApiHarness } from '../harnesses/api-harness.js';
import { CODEX_ICON } from '../harnesses/harness-icons.js';
import { makeHtmlPreviewPlugin } from '../plugins/html-preview-plugin.js';
import { makeQuestionPlugin } from '../plugins/question-plugin.js';
import { makeRemoteWorkspacePlugin } from '../plugins/remote-workspace.js';
import { GROUP_WORKING_SETTING } from '../plugins/section-plugins.js';
import { makeMemoryStore } from '../store/memory-store.js';
import { InfoTip } from '../widgets/InfoTip.js';
import type { AgentHarness, ChatTurn, InferenceEvent, InferenceProvider, ThreadMeta, ToolPlugin } from '../types.js';

afterEach(() => {
    cleanup();
    localStorage.clear();
});

function makeMockProvider(replyText = 'See `src/app.ts` and `Widget`.'): InferenceProvider {
    return {
        id: 'mock',
        getCapabilities: () => ({
            supportsVision: true,
            maxContext: 8192,
            maxConcurrency: 2,
            modelName: 'mock-model',
        }),
        async *streamChat(): AsyncIterable<InferenceEvent> {
            yield { kind: 'content', text: replyText };
            yield {
                kind: 'done',
                finish: 'stop',
                metrics: { promptTokens: 420, outputTokens: 25, tokensPerSecond: 44.5 },
            };
        },
    };
}

describe('AgentChat end-to-end UI', () => {
    it('sends a prompt, shows metrics, rewinds a user turn, and toggles sidebar in place', async () => {
        const store = makeMemoryStore();
        const controller = new ChatController({
            provider: makeMockProvider('Hello from mock!'),
            store,
            autoTitle: false,
            plugins: [makeQuestionPlugin(), makeHtmlPreviewPlugin()],
        });

        const { container } = render(<AgentChat controller={controller} />);
        const textarea = screen.getByRole('textbox', { name: /message/i });
        expect(textarea.closest('.arc-message-list')).toBeTruthy();
        fireEvent.change(textarea, { target: { value: 'Hi agent' } });
        fireEvent.keyDown(textarea, { key: 'Enter' });

        await waitFor(() => {
            expect(screen.getByText('Hello from mock!', { selector: '.arc-md-p' })).toBeInTheDocument();
        });
        expect(screen.getByText(/44\.5 tok\/s/)).toBeInTheDocument();

        // Sidebar toggle button stays anchored at .arc-sidebar-toggle-anchor
        const toggleBtn = container.querySelector('.arc-sidebar-toggle-anchor button') as HTMLButtonElement;
        expect(toggleBtn).toBeTruthy();
        fireEvent.click(toggleBtn);
        expect(container.querySelector('.arc-thread-list')).toBeNull();
        expect(container.querySelector('.arc-sidebar-toggle-anchor button')).toBeTruthy();

        // Rewind user message puts text back in composer and removes turn
        const rewindBtn = screen.getByTitle(/rewind/i);
        fireEvent.click(rewindBtn);
        await waitFor(() => {
            expect(screen.queryByText('Hello from mock!', { selector: '.arc-md-p' })).not.toBeInTheDocument();
        });
        expect((screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement).value).toBe('Hi agent');
    });

    it('retries a failed response from its error box', async () => {
        let failNext = true;
        const provider = makeMockProvider('Recovered');
        const controller = new ChatController({
            provider: {
                ...provider,
                streamChat(request) {
                    if (failNext) {
                        failNext = false;
                        throw new Error('No model is loaded');
                    }
                    return provider.streamChat(request);
                },
            },
            store: makeMemoryStore(),
            autoTitle: false,
        });
        render(<AgentChat controller={controller} />);
        await controller.send('Hi');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('No model is loaded');
        fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
        await waitFor(() => {
            expect(screen.getByText('Recovered', { selector: '.arc-md-p' })).toBeInTheDocument();
        });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows plugins\' items in the thread right-click menu and moves settled threads to a section', async () => {
        const store = makeMemoryStore();
        const controller = new ChatController({
            provider: makeMockProvider('ok'),
            store,
            autoTitle: false,
        });
        await controller.init();
        await controller.send('First thread');
        await controller.newThread();
        await controller.send('Second thread');

        const { container } = render(<AgentChat controller={controller} />);
        await waitFor(() => {
            expect(container.querySelectorAll('.arc-thread-item').length).toBeGreaterThanOrEqual(2);
        });
        const items = container.querySelectorAll('.arc-thread-item');
        fireEvent.contextMenu(items[0]);

        expect(getMenuLabels()).toEqual(['Mark as unread', 'Settle', 'Snooze▸', 'Archive', 'Rename', 'Delete']);

        fireEvent.click(screen.getByRole('menuitem', { name: 'Settle' }));
        await waitFor(() => {
            expect(screen.getByText(/^Settled$/i)).toBeInTheDocument();
        });
    });

    it('opens FileEditorTab on path click and splits SearchTab on result click with host context actions', async () => {
        const openInCode = vi.fn();
        const remotePlugin = makeRemoteWorkspacePlugin({
            transport: {
                readFiles: async paths => Object.fromEntries(paths.map(p => [p, { content: 'line1\nexport class Widget {}\n' }])),
                writeFiles: async files => Object.fromEntries(files.map(f => [f.path, { ok: true }])),
                listFiles: async () => [{ path: 'src/app.ts', size: 28 }],
                runScript: async () => ({ ok: true, text: 'ok' }),
                searchWorkspace: async () => [{ path: 'src/app.ts', line: 2, preview: 'export class Widget {}' }],
            },
            fileContextActions: [{ id: 'vscode', label: 'Open in VS Code', run: openInCode }],
        });

        const controller = new ChatController({
            provider: makeMockProvider('Check `src/app.ts` and `Widget`.'),
            store: makeMemoryStore(),
            autoTitle: false,
            plugins: [remotePlugin, makeQuestionPlugin(), makeHtmlPreviewPlugin()],
        });

        render(<AgentChat controller={controller} />);
        const textarea = screen.getByRole('textbox', { name: /message/i });
        fireEvent.change(textarea, { target: { value: 'find widget' } });
        fireEvent.keyDown(textarea, { key: 'Enter' });

        // Click symbol `Widget` -> opens SearchTab, then click search hit -> splits into FileEditorTab
        const symbolBtn = await screen.findByText('Widget');
        fireEvent.click(symbolBtn);

        const hit = await screen.findByText(/export class Widget/);
        fireEvent.click(hit);

        await waitFor(() => {
            expect(screen.getByDisplayValue(/export class Widget/)).toBeInTheDocument();
        });

        // Right-click file editor header -> custom desktop action runs
        const headerPath = screen.getByText('src/app.ts', { selector: '.arc-file-editor-head *' });
        fireEvent.contextMenu(headerPath);
        fireEvent.click(screen.getByText('Open in VS Code'));
        expect(openInCode).toHaveBeenCalledWith('src/app.ts', undefined);
    });

    it('Regression_2026_12_6 adds and resizes a note beside its own paragraph', async () => {
        const controller = new ChatController({ provider: makeMockProvider('First paragraph.\n\nSecond paragraph.'),
            store: makeMemoryStore() });
        await controller.send('test');
        render(<AgentChat controller={controller} />);
        const first = screen.getByText('First paragraph.', { selector: '.arc-md-p' }).closest<HTMLElement>('.arc-block')!;
        const second = screen.getByText('Second paragraph.', { selector: '.arc-md-p' }).closest<HTMLElement>('.arc-block')!;
        expect(within(second).queryByRole('button', { name: 'Add note' })).toBeNull();
        fireEvent.mouseEnter(second);
        fireEvent.click(within(second).getByRole('button', { name: 'Add note' }));
        const note = await screen.findByRole('textbox', { name: 'Margin note' });
        expect(second.querySelector('.arc-block-body > .arc-note-float')).toContainElement(note);
        expect(first).not.toContainElement(note);
        const divider = screen.getByRole('separator', { name: 'Resize margin note' });
        fireEvent.keyDown(divider, { key: 'ArrowLeft' });
        expect(divider.parentElement).toHaveStyle({ width: '216px' });
        expect(divider).toHaveAttribute('aria-valuetext', '216 pixels');
    });

    it('Regression_2026_12_4 places the folder picker after archived folder choices', async () => {
        const pickFolder = vi.fn(async () => '/picked');
        const controller = new ChatController({
            provider: makeMockProvider(), store: makeMemoryStore(),
            plugins: [makeRemoteWorkspacePlugin({ baseUrl: '/workspace', pickFolder })],
        });
        controller.setWorkingFolder('/archived');
        const archived = await controller.newThread();
        await controller.archiveThread(archived.id, true);
        controller.setWorkingFolder('/current');
        render(<AgentChat controller={controller} />);
        fireEvent.click(screen.getByRole('button', { name: 'Show working folders' }));
        await screen.findByRole('option', { name: '/archived' });
        const choices = screen.getAllByRole('option').filter(el => el.closest('[role=listbox]'));
        expect(choices.at(-1)).toHaveTextContent('Browse folder...');
        fireEvent.click(choices.at(-1)!);
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Working folder' })).toHaveValue('/picked'));
    });

    it('Regression_2026_12_5 displays interleaved Markdown and calls in stream order after reload', async () => {
        const store = makeMemoryStore();
        let round = 0;
        const provider: InferenceProvider = {
            id: 'interleaved',
            async *streamChat() {
                if (round++ === 0) {
                    yield { kind: 'content', text: 'Before' };
                    yield { kind: 'tool_call', id: 'call', name: 'example', arguments: {} };
                    yield { kind: 'content', text: 'After' };
                }
            },
        };
        const options = { provider, store, autoTitle: false };
        const writer = new ChatController(options);
        await writer.send('test');
        const reader = new ChatController(options);
        await reader.init();
        const { container } = render(<AgentChat controller={reader} />);
        expect(container.querySelector('.arc-turn-assistant')?.textContent).toMatch(/Before.*example.*After/s);
        for (const paragraph of ['Before', 'After']) {
            const block = screen.getByText(paragraph, { selector: '.arc-md-p' }).closest('.arc-block')!;
            fireEvent.mouseEnter(block);
            expect(block.querySelector('.arc-gutter-controls .arc-gutter-style')).toHaveAccessibleName('Block style');
        }
    });

    it('wraps finished work in a "Worked for" group, collapsed unless a member was expanded', async () => {
        const controller = new ChatController({
            provider: makeWorkerProvider(), store: makeMemoryStore(), autoTitle: false,
        });
        await controller.send('test');
        const { container } = render(<AgentChat controller={controller} />);
        expect(container.querySelector('.arc-work-group .arc-collapsed-line')).toHaveTextContent(/^Worked for \d+s$/);
        expect(screen.queryByText('Checking more.')).toBeNull();
        expect(screen.getByText('Here is the answer.')).toBeInTheDocument();

        await controller.setBlockAnnotation(controller.turns[1].id, 'tool:c1', { collapsed: false });
        expect(await screen.findByText('Checking more.')).toBeInTheDocument();

        fireEvent.click(container.querySelector('.arc-work-group .arc-block-header')!);
        await waitFor(() => expect(screen.queryByText('Checking more.')).toBeNull());
    });

    it('labels work from turns recorded without part timestamps "Worked for awhile"', async () => {
        const controller = new ChatController({
            provider: makeWorkerProvider(), store: makeMemoryStore(), autoTitle: false,
        });
        await controller.send('test');
        for (const part of controller.turns[1].parts!) {
            delete part.at;
        }
        const { container } = render(<AgentChat controller={controller} />);
        expect(container.querySelector('.arc-work-group .arc-collapsed-line')).toHaveTextContent(/^Worked for awhile$/);
    });

    it('offers a model picker and marks model handoffs in the conversation', async () => {
        const provider: InferenceProvider = {
            ...makeMockProvider(),
            listModels: async () => [
                { id: 'opus', name: 'Opus', isDefault: true },
                { id: 'haiku', name: 'Haiku', efforts: ['low'] },
            ],
        };
        const controller = new ChatController({ provider, store: makeMemoryStore(), autoTitle: false });
        await controller.init();
        await controller.send('one');
        const { container } = render(<AgentChat controller={controller} />);
        expect(container.querySelector('.arc-handoff')).toBeNull();

        pickModel('Haiku');
        expect(controller.model).toBe('haiku');
        const efforts = within(screen.getByRole('listbox', { name: 'Effort' })).getAllByRole('option');
        expect(efforts.map(option => option.textContent)).toEqual(['Default', 'Low']);

        await controller.send('two');
        const handoff = 'Model handoff: Opus → Haiku';
        await waitFor(() => expect(container.querySelector('.arc-handoff')).toHaveTextContent(handoff));
    });

    it('shows an InfoTip bubble while its icon is focused or hovered', () => {
        render(<InfoTip>Help text</InfoTip>);
        const icon = screen.getByRole('img', { name: 'More information' });
        fireEvent.focus(icon);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Help text');
        fireEvent.blur(icon);
        expect(screen.queryByRole('tooltip')).toBeNull();
        fireEvent.mouseEnter(icon);
        expect(icon).toHaveAccessibleDescription('Help text');
    });

    it('Bug_2026_12_infoTipFocus keeps focused help open when the pointer leaves', () => {
        render(<InfoTip>Help text</InfoTip>);
        const icon = screen.getByRole('img', { name: 'More information' });
        fireEvent.mouseEnter(icon);
        fireEvent.focus(icon);
        fireEvent.mouseLeave(icon);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Help text');
        fireEvent.keyDown(icon, { key: 'Escape' });
        expect(screen.queryByRole('tooltip')).toBeNull();
    });

    it('Bug_2026_12_modelPopupBounds keeps the effort list inside the viewport and supports the keyboard', async () => {
        const controller = new ChatController({ provider: makeMockProvider(), store: makeMemoryStore() });
        await controller.init();
        render(<Composer controller={controller} />);
        const getBounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(new DOMRect(window.innerWidth - 100, 0, 300, 200));
        fireEvent.click(screen.getByTitle('Model and effort'));
        getBounds.mockRestore();

        expect(screen.getByRole('dialog', { name: 'Model and effort' })).toHaveStyle({ right: '208px' });
        const defaultOption = screen.getByRole('option', { name: 'Default' });
        expect(defaultOption).toHaveFocus();
        fireEvent.keyDown(defaultOption, { key: 'ArrowDown' });
        const off = screen.getByRole('option', { name: 'Off' });
        expect(off).toHaveFocus();
        fireEvent.keyDown(off, { key: 'Enter' });
        expect(controller.effort).toBe('none');
        expect(screen.queryByRole('dialog', { name: 'Model and effort' })).toBeNull();
        expect(screen.getByTitle('Model and effort')).toHaveFocus();
    });

    it('hides the models turned off in Settings and starts models at their default effort', async () => {
        const provider: InferenceProvider = {
            ...makeMockProvider(),
            listModels: async () => [
                { id: 'opus', name: 'Opus', isDefault: true, efforts: ['low', 'high'], defaultEffort: 'high' },
                { id: 'haiku', name: 'Haiku', efforts: ['low', 'high'] },
                { id: 'sonnet', name: 'Sonnet' },
            ],
        };
        const controller = new ChatController({ provider, store: makeMemoryStore(), autoTitle: false });
        await controller.init();
        render(<><SettingsView controller={controller} /><Composer controller={controller} /></>);

        fireEvent.click(screen.getByRole('tab', { name: 'mock' }));
        fireEvent.click(screen.getByRole('switch', { name: 'Sonnet' }));
        expect(screen.queryByRole('combobox', { name: 'Default effort of Sonnet' })).toBeNull();
        expect(listOptions(screen.getByRole('combobox', { name: 'Default effort of Opus' }))).toEqual(['Low', 'High']);
        const haikuEffort = screen.getByRole('combobox', { name: 'Default effort of Haiku' });
        expect(listOptions(haikuEffort)).toEqual(['Low', 'High', 'Default']);
        selectOption(haikuEffort, 'Low');
        const defaultModel = screen.getByRole('combobox', { name: 'Default model' });
        expect(listOptions(defaultModel)).toEqual(['Opus', 'Haiku']);
        selectOption(defaultModel, 'Haiku');
        expect(controller.getDefaultModel('mock')).toBe('haiku');
        selectOption(defaultModel, 'Opus');

        expect(screen.getByTitle('Model and effort')).toHaveTextContent('Opus · High');
        pickModel('Haiku');
        expect(listOptions(screen.getByRole('listbox', { name: 'Model' }))).toEqual(['Opus', 'Haiku']);
        expect(listOptions(screen.getByRole('listbox', { name: 'Effort' }))).toEqual(['Low', 'High']);
        expect(screen.getByTitle('Model and effort')).toHaveTextContent('Haiku · Low');
    });

    it('lists harnesses as icons, which switch to their default model, and marks reasoning the new harness '
        + 'can\'t see', async () => {
        const thinker: InferenceProvider = {
            id: 'thinker',
            async *streamChat() {
                yield { kind: 'reasoning', text: 'Hmm' };
                yield { kind: 'content', text: 'Thought about it.' };
                yield { kind: 'done', finish: 'stop', metrics: {} };
            },
        };
        const mock: InferenceProvider = {
            ...makeMockProvider(),
            listModels: async () => [{ id: 'small', name: 'Small', isDefault: true }, { id: 'big', name: 'Big' }],
        };
        const harnesses = [
            makeApiHarness(thinker, { name: 'Thinker', icon: '/thinker.png' }),
            makeApiHarness(mock, { name: 'Mock Agent', icon: CODEX_ICON }),
            makeApiHarness({ ...makeMockProvider(), id: 'openai' }, { name: 'OpenAI' }),
            makeApiHarness({ ...makeMockProvider(), id: 'local' }, { name: 'Local llama' }),
        ];
        const controller = new ChatController({ harnesses, store: makeMemoryStore(), autoTitle: false });
        await controller.init();
        controller.setDefaultModel('mock', 'big');
        await controller.send('one');
        const { container } = render(<AgentChat controller={controller} />);
        fireEvent.click(screen.getByTitle('Model and effort'));
        const harnessList = screen.getByRole('listbox', { name: 'Harness' });
        expect(listOptionNames(harnessList)).toEqual(['Thinker', 'Mock Agent', 'OpenAI', 'Local llama']);
        const [thinkerIcon, mockIcon, openaiIcon, localIcon] = harnessList.querySelectorAll('.arc-harness-icon');
        expect(thinkerIcon).toHaveAttribute('src', '/thinker.png');
        expect(mockIcon!.querySelector('#arc-codex-icon-fill')).not.toBeNull();
        expect(openaiIcon!.querySelector('#arc-openai-badge-mask')).not.toBeNull();
        expect(localIcon).toHaveTextContent('LL');
        expect(listOptions(screen.getByRole('listbox', { name: 'Model' }))).toEqual(['Thinker']);
        expect(container.querySelector('.arc-thread-harness img')).toHaveAttribute('src', '/thinker.png');
        expect(container.querySelector('.arc-unseen')).toBeNull();

        fireEvent.click(within(harnessList).getByRole('option', { name: 'Mock Agent' }));
        expect(controller.harness.id).toBe('mock');
        expect(controller.model).toBe('big');
        expect(listOptions(screen.getByRole('listbox', { name: 'Model' }))).toEqual(['Small', 'Big']);
        expect(container.querySelector('.arc-unseen')).toHaveAttribute('title', "This isn't visible to the agent");
        await controller.send('two');
        await waitFor(() => expect(container.querySelector('.arc-handoff')).toHaveTextContent('Thinker → Mock'));
    });

    it('opens a subagent from its tool call or its row in the right panel, and confirms before Stop stops it too',
        async () => {
        const stopped: string[] = [];
        const harness: AgentHarness = {
            id: 'fake',
            openSession: () => ({
                async *run({ context }) {
                    yield { kind: 'tool_start', id: 't1', name: 'spawn_agent', arguments: {} };
                    yield { kind: 'agent_start', agentId: 't1', parentToolCallId: 't1', name: 'helper' };
                    yield { kind: 'content', text: 'Subagent at work', agentId: 't1' };
                    await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
                },
                stopAgent: agentId => stopped.push(agentId),
            }),
        };
        const controller = new ChatController({ harnesses: [harness], store: makeMemoryStore(), autoTitle: false });
        const run = controller.send('go');
        const { container } = render(<AgentChat controller={controller} />);
        await waitFor(() => expect(container.querySelector('.arc-subagent')).toHaveTextContent('helperRunning'));
        const subagent = container.querySelector<HTMLElement>('.arc-subagent')!;
        fireEvent.click(within(subagent).getByRole('button', { name: 'Open' }));
        await waitFor(() => expect(container.querySelector('.arc-subagent-tab')).toHaveTextContent('Subagent at work'));
        expect(container.querySelector('.arc-subagent-tab .arc-composer')).toBeNull();
        fireEvent.click(within(subagent).getByRole('button', { name: 'Stop' }));
        expect(stopped).toEqual(['t1']);

        act(() => controller.closePanelTab(controller.panelTabs[0].id));
        // Clicking the selected conversation shows its subagents, and again hides them
        expect(container.querySelector('.arc-thread-subagent')).toBeNull();
        const parentRow = () => container.querySelector<HTMLElement>(
            `.arc-thread-item[data-thread-id="${controller.activeThreadId}"]`)!;
        fireEvent.click(parentRow());
        fireEvent.click(parentRow());
        expect(container.querySelector('.arc-thread-subagent')).toBeNull();
        fireEvent.click(parentRow());
        const row = container.querySelector<HTMLElement>('.arc-thread-subagent')!;
        expect(row).toHaveTextContent('helperWorking');
        // Bug_2026_12_subagentIndent: under a folder, a subagent is indented one level more than its thread
        const getIndentDepth = (el: Element) =>
            el.parentElement!.querySelector<HTMLElement>('.arc-thread-indent')?.style.getPropertyValue('--arc-depth');
        expect(getIndentDepth(row)).toBe('1');
        act(() => controller.setGroupByFolder(true));
        expect(getIndentDepth(parentRow())).toBe('1');
        expect(getIndentDepth(container.querySelector('.arc-thread-subagent')!)).toBe('2');
        act(() => controller.setGroupByFolder(false));
        fireEvent.click(row);
        await waitFor(() => expect(container.querySelector('.arc-subagent-tab')).toHaveTextContent('Subagent at work'));

        const getComposer = () => container.querySelector<HTMLElement>('.arc-composer')!;
        fireEvent.click(within(getComposer()).getByRole('button', { name: 'Stop' }));
        expect(controller.busy).toBe(true);
        expect(getComposer()).toHaveTextContent('Also stop 1 running subagent(s)?');

        // Bug_2026_12_stopConfirmReset: the confirmation doesn't follow the user to another conversation
        const threadId = controller.activeThreadId!;
        act(() => controller.startNewConversation());
        expect(container.querySelector('.arc-thread-subagent')).toBeNull();
        await act(() => controller.selectThread(threadId));
        expect(getComposer()).not.toHaveTextContent('Also stop');
        fireEvent.click(within(getComposer()).getByRole('button', { name: 'Stop' }));
        fireEvent.click(within(getComposer()).getByRole('button', { name: 'Stop all' }));
        await run;
        expect(controller.turns[1].toolCalls?.[0].agent?.status).toBe('stopped');
    });

    it('replaces Generate titles with a Settings button that shows settings in place of the conversation', async () => {
        const controller = new ChatController({
            provider: makeMockProvider(), store: makeMemoryStore(), autoTitle: false,
        });
        await controller.send('One');
        const { container } = render(<AgentChat controller={controller}
            renderSettings={items => <>{items}<span>Custom setting</span></>} />);
        expect(screen.queryByText('Generate titles')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        expect(await screen.findByRole('region', { name: 'Settings' })).toHaveTextContent('Custom setting');
        expect(container.querySelector('.arc-message-list')).toBeNull();
        expect(container.querySelector('.arc-active')).toBeNull();
        fireEvent.click(screen.getByRole('switch', { name: 'Generate titles' }));
        expect(controller.autoTitleEnabled).toBe(true);
        const followupBehavior = screen.getByRole('combobox', { name: 'Followup behavior' });
        expect([...followupBehavior.querySelectorAll('option')].map(option => option.textContent)).toEqual([
            'Queue message (send when agent stops)',
            'Send soon (let thinking finish)',
            'Send immediately (interrupt tool calls)',
        ]);
        expect(followupBehavior).toHaveValue('queue');
        fireEvent.change(followupBehavior, { target: { value: 'soon' } });
        expect(controller.followupMode).toBe('soon');

        fireEvent.click(container.querySelector('.arc-thread-item')!);
        await waitFor(() => expect(container.querySelector('.arc-message-list')).toBeTruthy());
        expect(container.querySelector('.arc-thread-item')).toHaveClass('arc-active');
    });

    it('pins messages sent while busy above the composer, each with Edit, Send soon and Interrupt', async () => {
        let calls = 0;
        const provider: InferenceProvider = {
            id: 'busy',
            async *streamChat({ signal }) {
                calls += 1;
                if (calls === 1) {
                    yield { kind: 'content', text: 'Working' };
                    await new Promise(resolve => signal!.addEventListener('abort', resolve, { once: true }));
                    return;
                }
                yield { kind: 'content', text: 'Redirected' };
                yield { kind: 'done', finish: 'stop', metrics: {} };
            },
        };
        const controller = new ChatController({ provider, store: makeMemoryStore(), autoTitle: false });
        const { container } = render(<AgentChat controller={controller} />);
        const textarea = screen.getByRole('textbox', { name: /message/i });
        for (const text of ['first', 'second', 'third']) {
            fireEvent.change(textarea, { target: { value: text } });
            fireEvent.keyDown(textarea, { key: 'Enter' });
            await waitFor(() => expect(controller.busy).toBe(true));
        }
        expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();

        const queued = [...container.querySelectorAll<HTMLElement>('.arc-followup')];
        expect(queued.map(item => item.querySelector('.arc-user-bubble')?.textContent)).toEqual(['second', 'third']);
        expect(queued[0].closest('.arc-composer-dock')).toContainElement(textarea);

        const soon = within(queued[0]).getByRole('button', { name: 'Send soon' });
        const check = soon.querySelector('.arc-followup-check')!;
        expect(check).toHaveTextContent('');
        fireEvent.click(soon);
        expect(soon).toHaveAttribute('aria-pressed', 'true');
        expect(soon.querySelector('.arc-followup-check')).toHaveTextContent('✓');
        fireEvent.click(soon);
        expect(soon).toHaveAttribute('aria-pressed', 'false');

        fireEvent.click(within(queued[1]).getByRole('button', { name: 'Edit' }));
        expect(textarea).toHaveValue('third');
        expect(container.querySelectorAll('.arc-followup')).toHaveLength(1);

        fireEvent.click(within(queued[0]).getByRole('button', { name: 'Interrupt' }));
        await waitFor(() => {
            expect(screen.getByText('Redirected', { selector: '.arc-md-p' })).toBeInTheDocument();
        });
        expect(container.querySelector('.arc-followup')).toBeNull();
        expect(screen.getByText('second', { selector: '.arc-turn-user .arc-user-bubble' })).toBeInTheDocument();
    });

    it('groups threads by working folder in active and settled trees that share one selection', async () => {
        const controller = new ChatController({
            provider: makeMockProvider(), store: makeMemoryStore(), autoTitle: false,
        });
        controller.setWorkingFolder('/repo/alpha');
        await controller.send('A');
        const alphaId = controller.activeThreadId!;
        await controller.setSettled(alphaId, true);
        controller.startNewConversation();
        controller.setWorkingFolder('/repo/beta');
        await controller.send('B');
        const betaId = controller.activeThreadId!;
        const { container } = render(<AgentChat controller={controller} />);
        const folderName = () => container.querySelector(`[data-thread-id="${betaId}"] .arc-thread-path-tail`);
        expect(folderName()).toHaveTextContent(/^\/beta$/);
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        fireEvent.click(await screen.findByRole('switch', { name: 'Group by working folder' }));
        expect(folderName()).toBeNull();

        const folders = [...container.querySelectorAll('.arc-thread-folder')].map(el => el.textContent);
        expect(folders).toEqual(['beta▾1', 'alpha▾1']);
        const alphaRow = () => container.querySelector(`[data-thread-id="${alphaId}"]`)!;
        fireEvent.click(alphaRow());
        await waitFor(() => expect(alphaRow()).toHaveClass('arc-active'));
        expect(container.querySelectorAll('.arc-active')).toHaveLength(1);

        const alphaFolder = screen.getByRole('button', { name: /alpha.*▾/ });
        fireEvent.click(alphaFolder);
        expect(alphaFolder).toHaveAttribute('aria-expanded', 'false');
        expect(container.querySelector(`[data-thread-id="${alphaId}"]`)).toBeNull();
    });

    it('Regression_2026_12_8 keeps a rename box while other threads change', async () => {
        const controller = new ChatController({ provider: makeMockProvider(), store: makeMemoryStore() });
        await controller.send('A');
        const otherId = controller.activeThreadId!;
        controller.startNewConversation();
        await controller.send('B');
        const { container } = render(<AgentChat controller={controller} />);
        fireEvent.contextMenu(container.querySelector(`[data-thread-id="${controller.activeThreadId}"]`)!);
        fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
        const input = screen.getByRole('textbox', { name: 'Rename chat' });
        await controller.renameThread(otherId, 'Renamed elsewhere');
        await screen.findByText('Renamed elsewhere');
        expect(screen.getByRole('textbox', { name: 'Rename chat' })).toBe(input);
    });

    it('Regression_2026_12_9 keeps settings open when they open during thread creation', async () => {
        const controller = new ChatController({ provider: makeMockProvider(), store: makeMemoryStore() });
        render(<AgentChat controller={controller} />);
        const pending = controller.newThread();
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        await pending;
        await waitFor(() => expect(controller.activeType).toBe('settings'));
    });

    it('Regression_2026_12_A shows settings without the right panel, and goes back with Back or X', async () => {
        const controller = new ChatController({ provider: makeMockProvider(), store: makeMemoryStore() });
        await controller.newThread();
        controller.openPanelTab({ id: 'tab', kind: 'file', title: 'a.ts', path: 'a.ts' });
        render(<AgentChat controller={controller} />);
        for (const leave of ['Back', 'Close settings']) {
            fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
            await screen.findByRole('region', { name: 'Settings' });
            expect(screen.queryByRole('tab', { name: /a\.ts/ })).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: leave }));
            await screen.findByRole('tab', { name: /a\.ts/ });
        }
    });

    it('shows conversations of a custom type in their view', async () => {
        const controller = new ChatController({ provider: makeMockProvider(), store: makeMemoryStore() });
        await controller.newThread('image');
        render(<AgentChat controller={controller} conversationViews={{ image: () => <p>Image studio</p> }} />);
        expect(screen.getByText('Image studio')).toBeInTheDocument();
    });

    it('supports pluggable renderPanelTabs', async () => {
        const controller = new ChatController({
            provider: makeMockProvider('ok'),
            store: makeMemoryStore(),
            autoTitle: false,
        });
        controller.openPanelTab({ id: 't1', kind: 'html', title: 'CustomReport.html', path: '/r.html' });

        render(
            <AgentChat
                controller={controller}
                renderPanelTabs={({ tabs }) => (
                    <div data-testid="custom-tabs">{tabs.map(t => t.title).join(',')}</div>
                )}
            />,
        );
        expect(screen.getByTestId('custom-tabs')).toHaveTextContent('CustomReport.html');
    });

    it('shows a yellow-tinted New conversation draft at the top and preserves it across thread & tab switches', async () => {
        const store = makeMemoryStore();
        const controller = new ChatController({
            provider: makeMockProvider('Saved reply'),
            store,
            autoTitle: false,
            draftStorageKey: 'test.arc.drafts',
        });
        await controller.init();
        await controller.send('Existing thread');

        const { container, unmount } = render(<AgentChat controller={controller} />);
        // Click "+" to start a new conversation and type a draft
        fireEvent.click(screen.getByRole('button', { name: /new chat/i }));
        const textarea = screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement;
        fireEvent.change(textarea, { target: { value: 'Unsent prompt I do not want to lose' } });

        // Yellow-tinted draft item appears as the very first item in ThreadList
        const items = container.querySelectorAll('.arc-thread-item');
        expect(items[0]).toHaveClass('arc-thread-draft');
        expect(items[0].textContent).toContain('New conversation');
        expect(items[0].textContent).toContain('Unsent prompt I do not want to lose');

        // Switch to existing thread: composer clears for that thread, draft row stays at top
        fireEvent.click(items[1]);
        await waitFor(() => {
            expect((screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement).value).toBe('');
        });
        expect(container.querySelector('.arc-thread-item.arc-thread-draft')).toBeTruthy();

        // Click New conversation draft row: restores unsent prompt
        fireEvent.click(container.querySelector('.arc-thread-item.arc-thread-draft')!);
        expect((screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement).value)
            .toBe('Unsent prompt I do not want to lose');

        // Simulate tab switch (unmount + new controller mounting against same store & localStorage)
        unmount();
        const controller2 = new ChatController({
            provider: makeMockProvider('Saved reply'),
            store,
            autoTitle: false,
            draftStorageKey: 'test.arc.drafts',
        });
        await controller2.init();
        expect(controller2.newConversationDrafts).toHaveLength(1);
        expect(controller2.composerDraft).toBe('Unsent prompt I do not want to lose');
    });
});

describe('ThreadList rows', () => {
    it('show the working folder, status, draft tint and harness badge', async () => {
        let release!: () => void;
        const released = new Promise<void>(resolve => {
            release = resolve;
        });
        const provider: InferenceProvider = {
            id: 'mock',
            async *streamChat() {
                await released;
                yield { kind: 'content', text: 'Reply' };
            },
        };
        const controller = new ChatController({
            provider, store: makeMemoryStore(), autoTitle: false, draftStorageKey: false,
            initialWorkingFolder: 'C:\\AI-models\\agentic-react-chat',
        });
        await controller.init();
        const { container } = render(<ThreadList controller={controller} />);
        const sent = controller.send('First prompt');
        const row = await waitFor(() => getThreadRow(container, 'First prompt'));
        expect(row.querySelector('.arc-thread-path-head')).toHaveTextContent('C:\\AI-models');
        expect(row.querySelector('.arc-thread-path-tail')).toHaveTextContent('\\agentic-react-chat');
        expect(row.querySelector('.arc-thread-path .arc-folder-icon')).toHaveAttribute('data-initials', 'AC');
        expect(row.querySelector('.arc-thread-status')).toHaveTextContent('Working');
        expect(within(row).queryByRole('button', { name: 'Settle' })).toBeNull();

        await act(async () => {
            controller.startNewConversation();
            release();
            await sent;
        });
        expect(getThreadRow(container, 'First prompt').querySelector('.arc-thread-status')).toHaveTextContent('Done');
        expect(getThreadRow(container, 'First prompt').querySelector('.arc-thread-harness')).toHaveTextContent('MO');

        await act(() => controller.selectThread(controller.threads[0].id));
        act(() => controller.setComposerDraft('Unsent'));
        expect(getThreadRow(container, 'First prompt')).toHaveClass('arc-has-draft');
        expect(getThreadRow(container, 'First prompt').querySelector('.arc-thread-status')).toHaveTextContent('1m');
    });

    it('show how long threads with turns have been idle', async () => {
        const now = Date.now();
        const controller = await makeControllerWithThreads([
            { title: 'new' },
            { title: 'recent', turnCount: 2, updatedAt: now - 89 * 60_000 },
            { title: 'old', turnCount: 2, updatedAt: now - 37 * 3_600_000 },
        ]);
        const { container } = render(<ThreadList controller={controller} />);
        expect(getThreadRow(container, 'new').querySelector('.arc-thread-status')).toBeNull();
        expect(getThreadRow(container, 'recent').querySelector('.arc-thread-status')).toHaveTextContent('89m');
        expect(getThreadRow(container, 'old').querySelector('.arc-thread-status')).toHaveTextContent('2d');
    });

    it('offer a Settle button in the corner that settles a thread without opening it', async () => {
        const controller = await makeControllerWithThreads([{ title: 'a', turnCount: 1 }, { title: 'b', settled: true }]);
        const { container } = render(<ThreadList controller={controller} />);
        fireEvent.click(within(getThreadRow(container, 'a')).getByRole('button', { name: 'Settle' }));
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual(['Settled', 'a', 'b']));
        expect(controller.activeThreadId).toBeUndefined();

        fireEvent.click(within(getThreadRow(container, 'b')).getByRole('button', { name: 'Unsettle' }));
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual(['b', 'Settled', 'a']));
    });

    it('show a tooltip beside a thread with its folder, branch, model and subagents', async () => {
        const getBranch = vi.fn(async (folder?: string) => `branch of ${folder}`);
        const controller = await makeControllerWithThreads([
            { title: 'main', turnCount: 1, workingFolder: 'C:\\work\\proj', model: 'gpt-x', effort: 'high',
                contextTokens: 42_000 },
            { title: 'Explorer', parentId: 't0', createdAt: 1, turnCount: 1, agent: { id: 'a1', status: 'done' } },
            { title: 'Linter', parentId: 't0', createdAt: 2, turnCount: 1, agent: { id: 'a2', status: 'failed' } },
            { title: 'Tester', parentId: 't0', createdAt: 3, turnCount: 1, agent: { id: 'a3', status: 'running' },
                contextTokens: 1_500 },
        ], undefined, [{
            id: 'workspace', tools: [], workspace: {
                mode: 'folder', getBranch, listFiles: async () => [], readFiles: async () => ({}),
                writeFiles: async () => ({}),
            },
        }]);
        const { container } = render(<ThreadList controller={controller} />);
        const row = getThreadRow(container, 'main');
        fireEvent.mouseEnter(row);
        const tip = await screen.findByRole('tooltip');
        await waitFor(() => expect(tip).toHaveTextContent('Branchbranch of C:\\work\\proj'));
        expect(getBranch).toHaveBeenCalledWith('C:\\work\\proj');
        expect(row).toHaveAttribute('aria-describedby', tip.id);
        expect(tip).toHaveTextContent('inC:\\work\\proj');
        expect(tip).not.toHaveTextContent('Model');
        expect(tip).toHaveTextContent(/gpt-x · High42\.0k/);
        expect(within(tip).getByRole('list', { name: 'Subagents' })).toBeInTheDocument();
        expect([...tip.querySelectorAll('li')].map(item => item.textContent))
            .toEqual(['TesterWorking1.5k', '2 completed']);

        fireEvent.mouseLeave(row);
        expect(screen.queryByRole('tooltip')).toBeNull();
    });

    it('shows folder favicons, or else initials, beside folder names', async () => {
        const readFiles = async (paths: readonly string[], folder?: string) => Object.fromEntries(paths.map(path => [
            path, folder === '/w/site' && path === 'favicon.svg' ? { content: '<svg/>' } : { content: '', error: 'No' },
        ]));
        const controller = await makeControllerWithThreads([
            { title: 'a', workingFolder: '/w/agentic-react-chat' },
            { title: 'b', workingFolder: '/w/site' },
            { title: 'c', workingFolder: '/w/myProject' },
            { title: 'd', workingFolder: '/w/demo' },
        ], undefined, [{
            id: 'workspace', tools: [], workspace: {
                mode: 'folder', listFiles: async () => [], readFiles, writeFiles: async () => ({}),
            },
        }]);
        controller.setGroupByFolder(true);
        const { container } = render(<ThreadList controller={controller} />);
        const getIcons = () => [...container.querySelectorAll('.arc-thread-folder .arc-folder-icon')]
            .map(icon => icon.getAttribute('data-initials') ?? icon.getAttribute('src'));
        expect(getIcons()).toEqual(['AC', 'S', 'MP', 'D']);
        await waitFor(() => expect(getIcons()).toEqual([
            'AC', 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E', 'MP', 'D',
        ]));

        fireEvent.error(container.querySelector('img.arc-folder-icon')!);
        expect(getIcons()).toEqual(['AC', 'S', 'MP', 'D']);
    });

    it('starts a new chat in a folder from its + button', async () => {
        const controller = await makeControllerWithThreads([
            { title: 'a', workingFolder: '/w/alpha' },
            { title: 'b', workingFolder: '/w/beta' },
        ]);
        await controller.selectThread('t1');
        controller.setGroupByFolder(true);
        render(<ThreadList controller={controller} />);
        fireEvent.click(screen.getByRole('button', { name: 'New chat in alpha' }));
        expect(controller.activeThreadId).toBeUndefined();
        expect(controller.workingFolder).toBe('/w/alpha');
        expect(controller.threads.find(thread => thread.id === 't1')?.workingFolder).toBe('/w/beta');
        expect(screen.getByRole('button', { name: /alpha.*▾/ })).toHaveAttribute('aria-expanded', 'true');
    });

    it('Regression_2026_12_folder_initials: preserves letters outside the BMP', async () => {
        const controller = await makeControllerWithThreads([{ title: 'a', workingFolder: '/w/𐐀-project' }]);
        controller.setGroupByFolder(true);
        const { container } = render(<ThreadList controller={controller} />);
        expect(container.querySelector('.arc-folder-monogram')).toHaveAttribute('data-initials', '𐐀P');
    });

    it('Regression_2026_12_corner: honors a plugin corner action being disabled', async () => {
        const controller = await makeControllerWithThreads([{ title: 'a' }]);
        const onSelect = vi.fn();
        render(<ThreadList controller={controller} plugins={[{
            id: 'disabled-action',
            getCornerAction: () => ({ label: 'Unavailable', disabled: true, onSelect }),
        }]} />);
        const button = screen.getByRole('button', { name: 'Unavailable' });
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('Regression_2026_12_subagent_idle: refreshes a subagent idle label at its own boundary', async () => {
        vi.useFakeTimers();
        try {
            const now = Date.now();
            const controller = await makeControllerWithThreads([
                { title: 'main', turnCount: 1, updatedAt: now - 100 * 86_400_000 },
                { title: 'Explorer', parentId: 't0', turnCount: 1, updatedAt: now - 60_000,
                    agent: { id: 'a1', status: 'done' } },
            ]);
            const { container } = render(<ThreadList controller={controller} />);
            await act(() => controller.selectThread('t0'));
            fireEvent.click(getThreadRow(container, 'main'));
            expect(getThreadRow(container, 'Explorer')).toHaveTextContent('1m');
            await act(() => vi.advanceTimersByTimeAsync(500));
            await act(() => vi.advanceTimersByTimeAsync(29_500));
            expect(getThreadRow(container, 'Explorer')).toHaveTextContent('2m');
        } finally {
            vi.useRealTimers();
        }
    });

    it('show each unsent new conversation, which opens on click and can be discarded', async () => {
        const controller = new ChatController({
            provider: makeMockProvider('Reply'), store: makeMemoryStore(), autoTitle: false, draftStorageKey: false,
        });
        await controller.init();
        const { container } = render(<ThreadList controller={controller} />);
        act(() => controller.setComposerDraft('first'));
        fireEvent.click(screen.getByRole('button', { name: /new chat/i }));
        expect(getDraftPreviews()).toEqual(['first']);
        act(() => controller.setComposerDraft('second'));
        expect(getDraftPreviews()).toEqual(['second', 'first']);

        fireEvent.click(getDraftRows()[1]);
        expect(controller.composerDraft).toBe('first');
        expect(getDraftRows()[1]).toHaveClass('arc-active');
        fireEvent.contextMenu(getDraftRows()[0]);
        fireEvent.click(screen.getByRole('menuitem', { name: 'Discard draft' }));
        expect(getDraftPreviews()).toEqual(['first']);

        function getDraftRows(): Element[] {
            return [...container.querySelectorAll('.arc-thread-draft')];
        }

        function getDraftPreviews(): Array<string | null> {
            return getDraftRows().map(row => row.querySelector('.arc-thread-meta')!.textContent);
        }
    });

    it('show Ctrl+N on unsettled threads while Ctrl is held, and Ctrl+N opens one', async () => {
        const controller = new ChatController({
            provider: makeMockProvider('Reply'), store: makeMemoryStore(), autoTitle: false, draftStorageKey: false,
        });
        await controller.init();
        for (const prompt of ['one', 'two', 'three']) {
            controller.startNewConversation();
            await controller.send(prompt);
        }
        await controller.setSettled(controller.threads.find(thread => thread.title === 'two')!.id, true);
        const { container } = render(<ThreadList controller={controller} />);

        fireEvent.keyDown(window, { key: 'Control', ctrlKey: true });
        const rows = [...container.querySelectorAll('.arc-thread-item:not(.arc-settled)')];
        expect(rows.map(row => row.querySelector('.arc-thread-hotkey')?.textContent)).toEqual(['Ctrl+1', 'Ctrl+2']);
        expect(getThreadRow(container, 'two')).not.toHaveTextContent('Ctrl+');

        fireEvent.keyDown(window, { key: '2', ctrlKey: true });
        await waitFor(() => expect(rows[1]).toHaveClass('arc-active'));
        fireEvent.keyUp(window, { key: 'Control' });
        expect(container).not.toHaveTextContent('Ctrl+');
    });

    it('put threads in the sections of plugins, in order, or in the main section without them', async () => {
        const controller = await makeControllerWithThreads([
            { title: 'main' },
            { title: 'settled', settled: true },
            { title: 'snoozed', snoozedUntil: Date.now() + 60_000, settled: true },
            { title: 'archived', archived: true, snoozedUntil: Date.now() + 60_000 },
        ]);
        await controller.setShowArchived(true);
        const { container, rerender } = render(<ThreadList controller={controller} />);
        expect(getSectionsAndTitles(container)).toEqual([
            'main', 'Settled', 'settled', 'Snoozed', 'snoozed', 'Archived', 'archived',
        ]);

        rerender(<ThreadList controller={controller} plugins={[]} />);
        expect(getSectionsAndTitles(container)).toEqual(['main', 'archived', 'settled', 'snoozed']);
        fireEvent.contextMenu(getThreadRow(container, 'settled'));
        expect(getMenuLabels()).toEqual(['Mark as unread', 'Rename', 'Delete']);
    });

    it('show compact rows in Settled, Snoozed and Archived, whose section\'s plugin restores them', async () => {
        const meta = { turnCount: 1, workingFolder: 'C:\\work', preview: 'Some preview', harness: 'mock' };
        const controller = await makeControllerWithThreads([
            { title: 'main', ...meta },
            { title: 'settled', settled: true, ...meta },
            { title: 'snoozed', snoozedUntil: Date.now() + 60_000, settled: true, ...meta },
            { title: 'archived', archived: true, settled: true, ...meta },
        ]);
        await controller.setShowArchived(true);
        const { container } = render(<ThreadList controller={controller} />);
        const main = getThreadRow(container, 'main');
        expect(main).not.toHaveClass('arc-compact');
        expect(main.querySelector('.arc-thread-meta')).not.toBeNull();
        expect(within(main).getByRole('button', { name: 'Settle' })).toHaveTextContent('Settle');
        for (const [title, action] of [['settled', 'Unsettle'], ['snoozed', 'Unsnooze'], ['archived', 'Unarchive']]) {
            const row = getThreadRow(container, title);
            expect(row).toHaveClass('arc-compact');
            expect(row.querySelector('.arc-thread-meta, .arc-thread-path')).toBeNull();
            expect(row.querySelector('.arc-thread-status')).toHaveTextContent(/\d/);
            const button = within(row).getByRole('button', { name: action });
            expect(button.textContent).toBe('');
            expect(button.querySelector('svg')).not.toBeNull();
        }

        fireEvent.click(within(getThreadRow(container, 'archived')).getByRole('button', { name: 'Unarchive' }));
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual([
            'main', 'Settled', 'settled', 'archived', 'Snoozed', 'snoozed',
        ]));

        fireEvent.click(within(getThreadRow(container, 'snoozed')).getByRole('button', { name: 'Unsnooze' }));
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual([
            'main', 'Settled', 'settled', 'snoozed', 'archived',
        ]));
    });

    it('collapse and expand a section by clicking its header, which counts its threads', async () => {
        const controller = await makeControllerWithThreads([
            { title: 'main' }, { title: 'a', settled: true }, { title: 'b', settled: true },
        ]);
        const { container, unmount } = render(<ThreadList controller={controller} />);
        const header = screen.getByRole('button', { name: /Settled \(2\)/ });
        expect(header).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(header);
        expect(header).toHaveAttribute('aria-expanded', 'false');
        expect(getSectionsAndTitles(container)).toEqual(['main', 'Settled']);
        unmount();

        const { container: remounted } = render(<ThreadList controller={controller} />);
        expect(getSectionsAndTitles(remounted)).toEqual(['main', 'Settled']);
        fireEvent.click(screen.getByRole('button', { name: /Settled \(2\)/ }));
        expect(getSectionsAndTitles(remounted)).toEqual(['main', 'Settled', 'a', 'b']);
    });

    it('list all sections in one tree, leaving free space above the first compact section', async () => {
        const controller = await makeControllerWithThreads([
            { title: 'main' }, { title: 'settled', settled: true },
            { title: 'snoozed', snoozedUntil: Date.now() + 60_000 },
        ]);
        const { container } = render(<ThreadList controller={controller} />);
        expect(container.querySelectorAll('.arc-thread-tree')).toHaveLength(1);
        const pushedDown = [...container.querySelectorAll('.arc-thread-push-down')];
        expect(pushedDown.map(row => row.textContent)).toEqual(['Settled (1)▾']);
        expect(pushedDown[0].parentElement).toBe(getThreadRow(container, 'main').parentElement!.parentElement);
        expect(pushedDown[0].parentElement).toBe(getThreadRow(container, 'settled').parentElement!.parentElement);

        fireEvent.click(pushedDown[0]);
        expect(getSectionsAndTitles(container)).toEqual(['main', 'Settled', 'Snoozed', 'snoozed']);
        expect(screen.getByRole('button', { name: /Settled \(1\)/ })).toHaveAttribute('aria-expanded', 'false');
    });

    it('lists search hits by relevance with up to 3 snippets, showing matches in bold', async () => {
        const turn = (role: ChatTurn['role'], content: string): ChatTurn => ({ id: content, role, content, createdAt: 0 });
        const controller = await makeControllerWithThreads([
            { title: 'agent', settled: true, turns: [turn('user', 'hi'), turn('assistant', 'Pixels: pix')] },
            { title: 'prompt', turns: [turn('user', 'a\n\npix 1'), turn('user', 'pix 2'), turn('user', 'pix 3'),
                turn('user', 'pix 4')] },
        ]);
        const { container } = render(<ThreadList controller={controller} />);
        await act(() => controller.setSearchQuery('pix'));
        expect(getSectionsAndTitles(container)).toEqual(['prompt', 'Settled', 'agent']);
        const snippets = [...container.querySelectorAll('.arc-thread-snippet')];
        expect(snippets.map(snippet => snippet.innerHTML)).toEqual([
            '<strong>pix</strong> 1', '<strong>pix</strong> 2', '<strong>pix</strong> 4',
            '<strong>Pix</strong>els: <strong>pix</strong>',
        ]);
    });

    it('Regression_2026_12_search_collapse: shows counted hits without changing section collapse', async () => {
        const controller = await makeControllerWithThreads([
            { title: 'main' }, { title: 'match', settled: true }, { title: 'other', settled: true },
        ]);
        const { container } = render(<ThreadList controller={controller} />);
        fireEvent.click(screen.getByRole('button', { name: /Settled \(2\)/ }));

        await act(() => controller.setSearchQuery('match'));
        const header = screen.getByRole('button', { name: /Settled \(1\)/ });
        expect(header).toHaveAttribute('aria-expanded', 'true');
        expect(header).toBeDisabled();
        expect(getSectionsAndTitles(container)).toEqual(['Settled', 'match']);

        await act(() => controller.setSearchQuery(''));
        expect(getSectionsAndTitles(container)).toEqual(['main', 'Settled']);
        expect(screen.getByRole('button', { name: /Settled \(2\)/ })).toBeEnabled();
    });

    it('snooze a thread from the menu until it wakes, showing Woke until it is opened', async () => {
        const controller = await makeControllerWithThreads([{ title: 'later' }, { title: 'open' }]);
        const { container } = render(<ThreadList controller={controller} />);
        fireEvent.contextMenu(getThreadRow(container, 'later'));
        const hourItem = screen.getByRole('menuitem', { name: /^1 hour \(/ });
        const before = Date.now();
        fireEvent.click(hourItem);
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual(['open', 'Snoozed', 'later']));
        const laterId = controller.threads.find(thread => thread.title === 'later')!.id;
        expect(controller.threads.find(thread => thread.id === laterId)!.snoozedUntil)
            .toBeGreaterThanOrEqual(before + 3_600_000);

        await act(() => controller.updateThreadMeta(laterId, { snoozedUntil: Date.now() + 30 }));
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual(['later', 'open']));
        expect(getThreadRow(container, 'later').querySelector('.arc-woke')).toHaveTextContent('Woke');
        await act(() => controller.selectThread(laterId));
        await waitFor(() => expect(getThreadRow(container, 'later').querySelector('.arc-woke')).toBeNull());
        expect(controller.threads.find(thread => thread.id === laterId)!.snoozedUntil).toBeUndefined();
    });

    it('move working threads to a Working section if the user chooses', async () => {
        let release!: () => void;
        const released = new Promise<void>(resolve => {
            release = resolve;
        });
        const provider: InferenceProvider = {
            id: 'mock',
            async *streamChat() {
                await released;
                yield { kind: 'content', text: 'Reply' };
            },
        };
        const controller = await makeControllerWithThreads([{ title: 'idle' }], provider);
        controller.setSetting(GROUP_WORKING_SETTING, true);
        const { container } = render(<ThreadList controller={controller} />);
        const sent = controller.send('busy');
        await waitFor(() => expect(getSectionsAndTitles(container)).toEqual(['idle', 'Working', 'busy']));
        await act(async () => {
            release();
            await sent;
        });
        expect(getSectionsAndTitles(container)).toEqual(['busy', 'idle']);
    });

    it('offer the snooze times of the setting, pointing out ones it does not understand', async () => {
        const controller = await makeControllerWithThreads([{ title: 'a' }]);
        render(<SettingsView controller={controller} />);
        const field = screen.getByRole('textbox', { name: 'Snooze times' });
        expect(field).toHaveValue('1 hour, 3 hours, 1 day, 9am, Sat 9am, Mon 9am');
        fireEvent.change(field, { target: { value: '2 hours, someday' } });
        fireEvent.blur(field);
        expect(screen.getByText('Not understood: someday')).toBeInTheDocument();

        const { container } = render(<ThreadList controller={controller} />);
        fireEvent.contextMenu(getThreadRow(container, 'a'));
        const submenu = screen.getByRole('menu', { name: 'Snooze' });
        expect(within(submenu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
            expect.stringMatching(/^2 hours \(/),
        ]);

        fireEvent.change(field, { target: { value: 'someday' } });
        fireEvent.blur(field);
        expect(screen.getByRole('menuitem', { name: 'Snooze' })).toBeDisabled();
        expect(screen.queryByRole('menu', { name: 'Snooze' })).toBeNull();
    });

    async function makeControllerWithThreads(
        metas: ReadonlyArray<Partial<ThreadMeta> & { turns?: ChatTurn[] }>,
        provider = makeMockProvider('Reply'),
        plugins: readonly ToolPlugin[] = [],
    ): Promise<ChatController> {
        const store = makeMemoryStore();
        for (const [index, { turns, ...meta }] of metas.entries()) {
            const id = `t${index}`;
            await store.saveThreadMeta({
                id, title: '', createdAt: 0, updatedAt: metas.length - index, turnCount: 0, ...meta,
            });
            if (turns) {
                await store.saveTurns(id, turns);
            }
        }
        const controller = new ChatController({ provider, store, plugins, autoTitle: false, draftStorageKey: false });
        await controller.init();
        controller.startNewConversation();
        return controller;
    }

    /** Gets the section dividers and thread titles of `container`, from the top. */
    function getSectionsAndTitles(container: HTMLElement): string[] {
        const elements = container.querySelectorAll('.arc-thread-divider-label, .arc-thread-item .arc-thread-title');
        return [...elements].map(element => element.textContent ?? '');
    }

    function getThreadRow(container: HTMLElement, title: string): HTMLElement {
        const rows = [...container.querySelectorAll<HTMLElement>('.arc-thread-item')];
        const row = rows.find(item => item.querySelector('.arc-thread-title')?.textContent === title);
        if (!row) {
            throw new Error(`No thread row titled ${title}`);
        }
        return row;
    }
});

/** Makes a provider whose first reply works (reasoning, two tool calls and a line between them)
 *  and whose later replies answer in two paragraphs. */
function makeWorkerProvider(): InferenceProvider {
    let round = 0;
    return {
        id: 'worker',
        async *streamChat() {
            if (round++ === 0) {
                yield { kind: 'reasoning', text: 'Let me look.' };
                yield { kind: 'tool_call', id: 'c1', name: 'example', arguments: {} };
                yield { kind: 'content', text: 'Checking more.' };
                yield { kind: 'tool_call', id: 'c2', name: 'example', arguments: {} };
            } else {
                yield { kind: 'content', text: 'Here is the answer.\n\nIn two paragraphs.' };
            }
        },
    };
}

/** Gets the labels of the top level of the open context menu. */
function getMenuLabels(): string[] {
    const items = [...document.querySelector('.arc-context-menu')!.children];
    return items.map(item => (item.matches('button') ? item : item.firstElementChild)!.textContent ?? '');
}

/** Lists the labels of a native select or a popup listbox. */
function listOptions(list: HTMLElement): string[] {
    return within(list).getAllByRole('option').map(option => option.textContent ?? '');
}

/** Lists the accessible names of the options of a popup listbox. */
function listOptionNames(list: HTMLElement): string[] {
    return within(list).getAllByRole('option').map(option => option.getAttribute('aria-label') ?? '');
}

/** Chooses a model in the composer's model picker, opening it if needed. */
function pickModel(label: string): void {
    if (!screen.queryByRole('dialog', { name: 'Model and effort' })) {
        fireEvent.click(screen.getByTitle('Model and effort'));
    }
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Model' })).getByRole('option', { name: label }));
}

/** Picks the option labeled `label` in a `<select>`. */
function selectOption(select: HTMLElement, label: string): void {
    const option = within(select).getByRole('option', { name: label });
    fireEvent.change(select, { target: { value: option.getAttribute('value') } });
}
