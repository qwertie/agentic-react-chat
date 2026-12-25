import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
    ArcViewModel, connectEngine, getTurnText, makeMemorySettingsStorage, type AgentHarness,
} from 'agentic-react-chat';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { API_PATHS, CLI_HARNESSES, DEFAULT_SETTINGS } from '../shared/api.js';
import { makeDemoServer, type DemoServer } from './demo-server.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
    await Promise.all(cleanups.splice(0).map(cleanup => cleanup()));
});

describe('demo server', () => {
    it('runs conversations and keeps them in its data folder across restarts', async () => {
        const dataDir = await makeTempDir();
        const first = await startServer({ dataDir });
        const thread = (await openApp(first)).active!;
        await thread.send('Hello');
        await vi.waitFor(() => expect(thread.turns.map(getTurnText)).toEqual(['Hello', 'Hi from a']));
        await vi.waitFor(() => expect(thread.isBusy).toBe(false));
        await first.demo.close();

        const vm = await openApp(await startServer({ dataDir }));
        expect(vm.catalog.threads.map(meta => meta.title)).toEqual(['Hello']);
        expect(vm.active!.turns.map(getTurnText)).toEqual(['Hello', 'Hi from a']);
    });

    it('saves settings, offers their agents to open pages, and refuses other data', async () => {
        const dataDir = await makeTempDir();
        const server = await startServer({ dataDir });
        const vm = await openApp(server);
        expect(await server.send('GET', API_PATHS.settings)).toEqual({ status: 200, body: DEFAULT_SETTINGS });
        const next = { ...DEFAULT_SETTINGS, harnesses: ['openai'] };
        expect((await server.send('PUT', API_PATHS.settings, { body: next })).status).toBe(200);
        await vi.waitFor(() => expect(vm.models.harnesses.map(harness => harness.id)).toEqual(['openai']));
        expect((await server.send('PUT', API_PATHS.settings, { body: [1] })).status).toBe(400);
        await server.demo.close();
        const restarted = await startServer({ dataDir });
        expect((await restarted.send('GET', API_PATHS.settings)).body).toEqual(next);
    });

    it('Bug_2026_12_demoSettingsMigration retains the API and harnesses saved in the flat format', async () => {
        const dataDir = await makeTempDir();
        await writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({
            apiKind: 'openai', apiBaseUrl: 'http://localhost:8080/v1', apiKey: 'test-key', apiModel: 'local-model',
            apiSubagents: false, hostedHarnesses: ['codex'],
        }));
        const server = await startServer({ dataDir });
        expect((await server.send('GET', API_PATHS.settings)).body).toEqual({
            harnesses: ['codex', 'openai'],
            openai: { baseUrl: 'http://localhost:8080/v1', apiKey: 'test-key', model: 'local-model', subagents: false },
            anthropic: DEFAULT_SETTINGS.anthropic,
        });
    });

    it('refuses API requests from other sites and other host names', async () => {
        const server = await startServer();
        const settings = (headers: Record<string, string>) => server.send('GET', API_PATHS.settings, { headers });
        expect((await settings({ origin: 'https://evil.example' })).status).toBe(403);
        expect((await settings({ host: 'evil.example' })).status).toBe(403);
        expect((await settings({ origin: `http://127.0.0.1:${server.port}` })).status).toBe(200);
    });

    it('Regression_2026_12_2: completes overlapping settings saves', async () => {
        const server = await startServer();
        const replies = await Promise.all(Array.from({ length: 8 }, (_, revision) =>
            server.send('PUT', API_PATHS.settings, { body: { ...DEFAULT_SETTINGS, revision } })));
        expect(replies.map(reply => reply.status)).toEqual(Array(8).fill(200));
        expect((await server.send('GET', API_PATHS.settings)).body).toMatchObject({ revision: 7 });
    });

    it('serves its own pages only', async () => {
        const server = await startServer();
        const foreign = new WebSocket(server.socketUrl, { origin: 'https://evil.example' });
        await expect(new Promise((resolve, reject) => {
            foreign.on('open', resolve);
            foreign.on('error', reject);
        })).rejects.toThrow();
    });
});

interface TestServer {
    demo: DemoServer;
    port: number;
    socketUrl: string;
    /** Sends a request with exact headers (which `fetch` won't let us set) and parses JSON replies. */
    send(method: string, pathname: string, options?: { body?: unknown; headers?: Record<string, string> })
        : Promise<{ status: number; body: unknown }>;
}

async function startServer(options: { dataDir?: string } = {}): Promise<TestServer> {
    const demo = await makeDemoServer({
        dataDir: options.dataDir ?? await makeTempDir(),
        defaultFolder: await makeTempDir(),
        cliHarnesses: CLI_HARNESSES.map(harness => makeFakeHarness(harness.id)),
    });
    await new Promise<void>(resolve => demo.server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => demo.server.listening ? demo.close() : Promise.resolve());
    const port = (demo.server.address() as AddressInfo).port;
    return { demo, port, socketUrl: `ws://127.0.0.1:${port}${API_PATHS.engine}`, send };

    function send(method: string, pathname: string, sendOptions: { body?: unknown; headers?: Record<string, string> } = {})
        : Promise<{ status: number; body: unknown }> {
        return new Promise((resolve, reject) => {
            const req = httpRequest({ host: '127.0.0.1', port, method, path: pathname, headers: sendOptions.headers },
                res => {
                    const chunks: Buffer[] = [];
                    res.on('data', chunk => chunks.push(chunk));
                    res.on('end', () => {
                        const text = Buffer.concat(chunks).toString('utf8');
                        const isJson = res.headers['content-type']?.startsWith('application/json');
                        resolve({ status: res.statusCode ?? 0, body: isJson ? JSON.parse(text) : text });
                    });
                });
            req.on('error', reject);
            req.end(sendOptions.body === undefined ? undefined : JSON.stringify(sendOptions.body));
        });
    }
}

/** Opens an app as the page does. */
async function openApp(server: TestServer): Promise<ArcViewModel> {
    const engine = await connectEngine({ url: server.socketUrl });
    cleanups.push(() => engine.dispose());
    const vm = new ArcViewModel({ engine, tabStorage: makeMemorySettingsStorage() });
    await vm.init();
    return vm;
}

async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'arc-demo-test-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

function makeFakeHarness(id: string): AgentHarness {
    return {
        id,
        openSession: () => ({
            async *run() {
                yield { kind: 'content', text: 'Hi from a' };
            },
        }),
    };
}
