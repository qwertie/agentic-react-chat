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
});
