import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { initUi, m } from '@holders/core/react';
import { htmlHead } from '@holders/html';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArcViewModel, makeMemorySettingsStorage, makeMemoryStore } from 'agentic-react-chat';

import { DemoControls } from './DemoControls.js';
import { getDefaultSettings, useDemoSettings } from './demo-settings.js';
import { LiveDemo } from './LiveDemo.js';
import { CustomerServiceView } from './views/CustomerServiceView.js';
import { DefaultView } from './views/DefaultView.js';
import { PROJECTS, ProjectsView } from './views/ProjectsView.js';
import { WizardView } from './views/WizardView.js';
import { useWidgetSet } from './widget-sets.js';

vi.mock('@holders/html-3d', () => {
    throw new Error('Stage download failed');
});

afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    initUi({ heads: htmlHead });
});

describe('Homepage demo', () => {
    it('navigates wizard steps and follows a new prompt sent from an earlier step', async () => {
        const vm = await startVm();
        const thread = vm.active!;
        await thread.send('First question');
        await thread.send('Second question');
        render(<WizardView vm={vm} gate="Model gate" placeholder="Message" />);
        expect(screen.getByText('Second question')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Previous/ }));
        expect(screen.getByText('First question', { selector: '.arc-user-bubble' })).toBeInTheDocument();
        expect(screen.queryByText('Second question')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        expect(screen.getByText('Second question')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Previous/ }));
        fireEvent.change(screen.getByRole('textbox', { name: /Message/ }), { target: { value: 'Third question' } });
        fireEvent.keyDown(screen.getByRole('textbox', { name: /Message/ }), { key: 'Enter' });
        await screen.findByText('Third question');
        expect(screen.getByText('Step 3 of 3')).toBeInTheDocument();
        expect(screen.queryByText('First question', { selector: '.arc-user-bubble' })).toBeNull();
        await waitFor(() => expect(thread.isBusy).toBe(false));
        await vm.dispose();
    });

    it('loads the preceding wizard step across a stored page boundary', async () => {
        const vm = await startVm();
        const thread = vm.active!;
        await thread.send('Older question');
        await thread.send('Newer question');
        const reloaded = await startVm(vm.catalog.store, 2);
        render(<WizardView vm={reloaded} gate="Model gate" placeholder="Message" />);
        fireEvent.click(screen.getByRole('button', { name: /Previous/ }));
        await screen.findByText('Older question');
        expect(screen.queryByText('Newer question')).toBeNull();
        await reloaded.dispose();
        await vm.dispose();
    });

    it('creates conversations in each project and shares selection with the other views', async () => {
        const vm = await startVm();
        const { rerender } = render(<ProjectsView vm={vm} gate="Model gate" placeholder="Message" />);
        fireEvent.click(screen.getByRole('button', { name: 'Project Barbarosa' }));
        await waitFor(() => expect(vm.active?.workingFolder).toBe(PROJECTS[1].folder));
        await act(() => vm.active!.send('Barbarosa question'));
        const barbarosaId = vm.activeId;
        fireEvent.click(screen.getByRole('button', { name: 'Project Charlie' }));
        await waitFor(() => expect(vm.active?.workingFolder).toBe(PROJECTS[2].folder));
        fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
        expect(vm.active?.workingFolder).toBe(PROJECTS[2].folder);
        fireEvent.click(screen.getByRole('button', { name: 'Project Barbarosa' }));
        await waitFor(() => expect(vm.activeId).toBe(barbarosaId));
        rerender(<CustomerServiceView vm={vm} gate="Model gate" placeholder="Message" />);
        openChatIfCollapsed();
        expect(screen.getByText('Barbarosa question')).toBeInTheDocument();
        await vm.dispose();
    });

    it.each([DefaultView, WizardView, CustomerServiceView, ProjectsView])(
        'shows the model gate in an empty conversation (%#)', async View => {
            vi.stubGlobal('matchMedia', () => ({ matches: false }));
            const vm = await startVm();
            render(<View vm={vm} gate={<button>Load model</button>} placeholder="Message" />);
            openChatIfCollapsed();
            expect(screen.getByRole('button', { name: 'Load model' })).toBeInTheDocument();
            await vm.dispose();
        },
    );

    it('replaces and restores registry widgets when switching between HTML and Retro 95', () => {
        function Widgets(p: { retro: boolean }) {
            const { set } = useWidgetSet(p.retro ? 'retro' : 'html');
            return <div key={set}><m.Button>Example</m.Button></div>;
        }
        const { rerender } = render(<Widgets retro={false} />);
        expect(screen.getByRole('button')).not.toHaveClass('w95-btn');
        rerender(<Widgets retro />);
        expect(screen.getByRole('button')).toHaveClass('w95-btn');
        rerender(<Widgets retro={false} />);
        expect(screen.getByRole('button')).not.toHaveClass('w95-btn');
    });

    it('loads and installs the MUI widget set on demand', async () => {
        function Widgets() {
            const { set } = useWidgetSet('mui');
            return <div key={set}><m.Button>Example</m.Button></div>;
        }
        render(<Widgets />);
        expect(screen.getByRole('button')).not.toHaveClass('MuiButton-root');
        await waitFor(() => expect(screen.getByRole('button')).toHaveClass('MuiButton-root'), { timeout: 15000 });
    });

    it('Regression_2026_12_8 falls back to HTML and reports a failed 3D widget download', async () => {
        const { result } = renderHook(() => useWidgetSet('3d'));
        await waitFor(() => expect(result.current.error).toBeTruthy());
        expect(result.current.set).toBe('html');
    });

    it('Regression_2026_12_5 validates persisted settings instead of accepting non-boolean values', () => {
        localStorage.setItem('arc-site-demo-settings', JSON.stringify({
            view: 'missing', widgets: 'retro', theme: 'paper', mode: 'dim', allowNotes: 'false', showMenu: 0,
            easterEggs: [],
        }));
        const { result } = renderHook(useDemoSettings);
        expect(result.current[0]).toEqual({
            view: 'default', widgets: 'retro', theme: 'paper', mode: 'light', allowNotes: true, showMenu: true,
            easterEggs: false,
        });
    });

    it('defaults to the Christmas theme in December only, and saves only the settings chosen', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 11, 20));
        const december = renderHook(useDemoSettings).result;
        expect(december.current[0].theme).toBe('christmas');
        act(() => december.current[1]({ view: 'wizard' }));
        act(() => december.current[1]({ mode: 'dark' }));
        expect(JSON.parse(localStorage.getItem('arc-site-demo-settings')!)).toEqual({ view: 'wizard', mode: 'dark' });
        vi.setSystemTime(new Date(2027, 0, 2));
        const january = renderHook(useDemoSettings).result;
        expect(january.current[0]).toMatchObject({ view: 'wizard', mode: 'dark', theme: 'default' });
    });

    it('turns features on and off with push buttons', () => {
        const onChange = vi.fn();
        render(<DemoControls settings={getDefaultSettings()} onChange={onChange} />);
        const button = screen.getByRole('button', { name: 'Easter eggs' });
        expect(button).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(button);
        expect(onChange).toHaveBeenCalledWith({ easterEggs: true });
    });

    it('opens the support chat from its launcher, without the buttons beside blocks, and minimizes it', async () => {
        const vm = await startVm();
        await vm.active!.send('Hello');
        render(<CustomerServiceView vm={vm} gate="Model gate" placeholder="Message" />);
        expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Chat with us' }));
        const block = screen.getByText('A reply.').closest<HTMLElement>('.arc-block')!;
        fireEvent.mouseEnter(block);
        expect(screen.queryByRole('button', { name: 'Collapse block' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Minimize chat' }));
        expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Chat with us' })).toBeInTheDocument();
        await vm.dispose();
    });

    it('keeps settings usable when browser storage is blocked', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Blocked'); });
        const { result } = renderHook(useDemoSettings);
        act(() => result.current[1]({ view: 'wizard' }));
        expect(result.current[0].view).toBe('wizard');
    });

    it('Regression_2026_12_6 keeps the customer-service draft while confirming an IME composition', async () => {
        const vm = await startVm();
        render(<CustomerServiceView vm={vm} gate="Model gate" placeholder="Message" />);
        openChatIfCollapsed();
        const input = screen.getByRole('textbox', { name: 'Message' });
        fireEvent.change(input, { target: { value: 'こんにちは' } });
        fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
        expect(input).toHaveValue('こんにちは');
        expect(vm.active!.isBusy).toBe(false);
        fireEvent.keyDown(input, { key: 'Enter' });
        await screen.findByText('こんにちは');
        await waitFor(() => expect(vm.active!.isBusy).toBe(false));
        await vm.dispose();
    });

    it('Regression_2026_12_7 returns to a chat when switching from Settings to a custom view', async () => {
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        vi.stubGlobal('IntersectionObserver', class {
            observe() {}
            disconnect() {}
        });
        const { container } = render(<LiveDemo />);
        await screen.findByRole('button', { name: /Load Falcon/ });
        fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
        await screen.findByRole('region', { name: 'Settings' });
        fireEvent.click(screen.getByRole('radio', { name: 'Wizard' }));
        await waitFor(() => expect(container.querySelector('.demo-wizard-title')).not.toHaveTextContent('Settings'));
        expect(screen.getByRole('button', { name: /Load Falcon/ })).toBeInTheDocument();
    });
});

/** Opens the customer-service chat if its launcher is showing. */
function openChatIfCollapsed() {
    const launcher = screen.queryByRole('button', { name: 'Chat with us' });
    if (launcher) {
        fireEvent.click(launcher);
    }
}

/** Makes the homepage's view model with an in-memory store and an immediate mock reply. */
async function startVm(store = makeMemoryStore(), windowSize = 20) {
    const vm = new ArcViewModel({
        provider: {
            id: 'demo-test',
            getCapabilities: () => ({ supportsVision: false }),
            async *streamChat() {
                yield { kind: 'content' as const, text: 'A reply.' };
                yield { kind: 'done' as const, finish: 'stop' as const, metrics: {} };
            },
        },
        store,
        windowSize,
        settingsStorage: makeMemorySettingsStorage(),
        autoTitle: false,
        initialWorkingFolder: PROJECTS[0].folder,
    });
    await vm.init();
    return vm;
}
