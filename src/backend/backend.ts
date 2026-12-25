import path from 'node:path';

import { LocalEngine, type LocalEngineOptions } from '../core/LocalEngine.js';
import { serveEngine, TERMINAL_CHANNEL } from '../core/serve-engine.js';
import { makeRemoteWorkspacePlugin } from '../plugins/remote-workspace.js';
import { getWorkspaceMethods } from '../plugins/rpc-workspace.js';
import { makeChannel } from '../rpc.js';
import type { MessageSocket } from '../socket.js';
import { makeFileStore } from '../store/file-store.js';
import { makeFileSettingsStorage } from './file-settings.js';
import { makeNodeWorkspace } from './node-workspace.js';
import { makeTerminalHost, type TerminalHostOptions } from './terminal-host.js';

/** Options for `makeBackend`: those of its `LocalEngine`, and where things are. */
export interface BackendOptions extends LocalEngineOptions {
    /** Folder for the conversations (`conversations/`) and settings (`settings.json`). Only one
     *  process should use it at a time. */
    dataDir: string;
    /** Working folder of conversations that name none. */
    defaultFolder: string;
    terminals?: TerminalHostOptions;
}

/** Keeps conversations and runs their agents on this computer, for the apps that connect to it. */
export interface Backend {
    readonly engine: LocalEngine;
    /** Serves one connection of a `RemoteEngine` until it closes. What it asks for can run any
     *  command, so accept connections only from trusted apps. */
    serve(socket: MessageSocket): void;
    /** Stops the agents and ends the terminals. Close the sockets yourself. */
    close(): Promise<void>;
}

/** Makes a backend, whose agents can use the files of this computer through a workspace plugin,
 *  besides `options.plugins`. Accept WebSocket connections with any server (e.g. the `ws` package)
 *  and pass each to `serve`. */
export function makeBackend({ dataDir, defaultFolder, terminals, ...options }: BackendOptions): Backend {
    const workspace = makeNodeWorkspace({ defaultFolder });
    const engine = new LocalEngine({
        store: makeFileStore(path.join(dataDir, 'conversations')),
        settingsStorage: makeFileSettingsStorage(path.join(dataDir, 'settings.json')),
        ...options,
        plugins: [makeRemoteWorkspacePlugin({ transport: workspace }), ...options.plugins ?? []],
    });
    const terminalHost = makeTerminalHost({ cwd: defaultFolder, ...terminals });
    const methods = getWorkspaceMethods(workspace);
    // Failures show in the apps that connect, as they wait for this too
    void engine.init().catch(() => undefined);
    return {
        engine,
        serve(socket) {
            serveEngine(engine, socket, { methods });
            terminalHost.serve(makeChannel(socket, TERMINAL_CHANNEL));
        },
        async close() {
            terminalHost.close();
            await engine.dispose();
        },
    };
}
