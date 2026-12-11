import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentChat } from '../components/AgentChat.js';
import { ChatController } from '../core/ChatController.js';
import { makeHtmlPreviewPlugin } from '../plugins/html-preview-plugin.js';
import { makeQuestionPlugin } from '../plugins/question-plugin.js';
import { makeRemoteWorkspacePlugin } from '../plugins/remote-workspace.js';
import { makeMemoryStore } from '../store/memory-store.js';
import type { InferenceEvent, InferenceProvider } from '../types.js';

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

    it('shows Archive first in thread right-click menu and moves settled threads to bottom', async () => {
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

        const menuButtons = Array.from(document.querySelectorAll('.arc-context-menu-item')).map(b => b.textContent);
        expect(menuButtons[0]).toMatch(/Archive/i);
        expect(menuButtons[1]).toMatch(/Rename/i);
        expect(menuButtons[2]).toMatch(/Settle/i);
        expect(menuButtons[3]).toMatch(/Delete/i);

        fireEvent.click(screen.getByText(/^Settle$/i));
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
        expect(controller2.hasNewConversationDraft).toBe(true);
        expect(controller2.composerDraft).toBe('Unsent prompt I do not want to lose');
    });
});
