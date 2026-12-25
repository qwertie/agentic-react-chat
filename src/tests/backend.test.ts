// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeBackend, type Backend, type BackendOptions } from '../backend/index.js';
import { connectEngine, pairDevice, type RemoteEngine } from '../core/RemoteEngine.js';
import { makeApiHarness } from '../harnesses/api-harness.js';
import type { MessageSocket } from '../socket.js';
import type { InferenceProvider } from '../types.js';
import { makeSocketPair } from './fake-socket.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

describe('pairing', () => {
    it('lets only trusted and paired devices use the backend, until they are removed', async () => {
        const { backend, connect } = await startBackend('A');
        await expect(connectEngine({ connect })).rejects.toThrow('Pair this device');
        await expect(connectEngine({ connect, token: 'x' })).rejects.toThrow('not paired');

        const local = await open(() => connect(true));
        const { code } = await local.callBackend('makePairingCode');
        await expect(pairDevice({ connect }, '00000000', 'Phone')).rejects.toThrow('wrong');
        const token = await pairDevice({ connect }, code, 'Phone');
        await expect(pairDevice({ connect }, code, 'Phone')).rejects.toThrow('no pairing code');

        const phone = await connectEngine({ connect, token });
        cleanups.push(() => phone.dispose());
        const [device] = await phone.callBackend('listDevices');
        expect(device).toEqual({ id: device.id, name: 'Phone', pairedAt: expect.any(Number) });
        await local.callBackend('removeDevice', device.id);
        await vi.waitFor(() => expect(phone.isConnected).toBe(false));
        await expect(connectEngine({ connect, token })).rejects.toThrow('not paired');
        expect(backend.makePairingCode()).toMatch(/^\d{8}$/);
    });

    it('ends a code after five wrong guesses', async () => {
        const { backend, connect } = await startBackend('A');
        const code = backend.makePairingCode();
        const wrong = code === '00000000' ? '11111111' : '00000000';
        for (let i = 0; i < 5; i++) {
            await expect(pairDevice({ connect }, wrong, 'X')).rejects.toThrow('wrong');
        }
        await expect(pairDevice({ connect }, code, 'X')).rejects.toThrow('no pairing code');
    });
});

describe('machines', () => {
    it('uses another machine\'s files, and passes on its engine to a client', async () => {
        const { a, b, local } = await startTwoMachines();
        const workspace = a.machines.getWorkspace('B');
        expect(await workspace.writeFiles([{ path: 'x.txt', content: 'hi' }])).toEqual({ 'x.txt': { ok: true } });
        expect((await workspace.readFiles(['x.txt']))['x.txt'].content).toBe('hi');
        expect(await local.callBackend('listMachines')).toEqual([{ name: 'B', url: 'B', isConnected: true }]);

        const throughA = await local.connectMachine('B');
        cleanups.push(() => throughA.dispose());
        await b.engine.catalog.add({ id: 't1', title: 'On B', createdAt: 1, updatedAt: 1, turnCount: 1 });
        await vi.waitFor(() => expect(throughA.catalog.threads.map(meta => meta.title)).toEqual(['On B']));
        expect(local.catalog.threads).toEqual([]);

        await local.callBackend('removeMachine', 'B');
        expect(() => a.machines.getWorkspace('B')).toThrow('no machine "B"');
    });

    it('Bug_2026_12_removed_machine_closes_relays', async () => {
        const { local } = await startTwoMachines();
        const remote = await local.connectMachine('B');
        cleanups.push(() => remote.dispose());
        await local.callBackend('removeMachine', 'B');
        await vi.waitFor(() => expect(remote.isConnected).toBe(false));
    });

    it('tells a client when the machine behind the backend goes away', async () => {
        const { local, socketsOfB } = await startTwoMachines();
        const throughA = await local.connectMachine('B');
        cleanups.push(() => throughA.dispose());
        const events: string[] = [];
        throughA.subscribe(event => events.push(event.kind));
        socketsOfB.at(-1)!.close();
        await vi.waitFor(() => expect(events).toEqual(['reconnected']));
        expect(local.isConnected).toBe(true);
    });
});

/** Starts machine B, and machine A as a paired device of it. `local` is a client of A. */
async function startTwoMachines() {
    let a: Awaited<ReturnType<typeof startBackend>>;
    const b = await startBackend('B', async () => a.connect());
    const socketsOfB: MessageSocket[] = [];
    a = await startBackend('A', async () => {
        const socket = await b.connect();
        socketsOfB.push(socket);
        return socket;
    });
    const local = await open(() => a.connect(true));
    await local.callBackend('addMachine', 'B', b.backend.makePairingCode());
    return { a: a.backend, b: b.backend, local, socketsOfB };
}

async function startBackend(name: string, connectMachine?: BackendOptions['connectMachine']) {
    const [dataDir, defaultFolder] = [await makeTempDir(), await makeTempDir()];
    const provider: InferenceProvider = {
        id: 'fake',
        async *streamChat() {
            yield { kind: 'content', text: `Reply of ${name}` };
        },
    };
    const backend: Backend = makeBackend({
        name, dataDir, defaultFolder, harnesses: [makeApiHarness(provider)], connectMachine,
    });
    cleanups.push(() => backend.close());
    return {
        backend,
        defaultFolder,
        async connect(isTrusted = false): Promise<MessageSocket> {
            const [client, server] = makeSocketPair();
            backend.serve(server, { isTrusted });
            return client;
        },
    };
}

async function open(connect: () => Promise<MessageSocket>): Promise<RemoteEngine> {
    const engine = await connectEngine({ connect });
    cleanups.push(() => engine.dispose());
    return engine;
}

async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'arc-backend-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    return dir;
}
