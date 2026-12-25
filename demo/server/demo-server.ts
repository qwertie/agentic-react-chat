import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';

import {
    makeHousekeepingPlugin, makeHtmlPreviewPlugin, makeQuestionPlugin, type AgentHarness,
} from 'agentic-react-chat';
import { makeBackend, makeFileSettingsStorage } from 'agentic-react-chat/backend';
import { WebSocketServer } from 'ws';

import { API_PATHS, type DemoSettings } from '../shared/api.js';
import { listHarnesses, loadDemoSettings, saveDemoSettings } from './demo-settings.js';
import { getUrl, HttpError, readJson, Router, sendHttpError, sendJson } from './http.js';

/** Options for `makeDemoServer`. */
export interface DemoServerOptions {
    /** Folder of the demo's settings (`settings.json`) and of the backend's data. */
    dataDir: string;
    /** Working folder of conversations that name none. */
    defaultFolder: string;
    /** The harnesses of `CLI_HARNESSES`. */
    cliHarnesses: readonly AgentHarness[];
    /** Serves requests outside `/api/`, e.g. Vite's dev middleware for the page. */
    servePage?: (req: IncomingMessage, res: ServerResponse) => void;
}

/** The demo's backend: an HTTP server (not yet listening) for the routes of `API_PATHS`. */
export interface DemoServer {
    server: Server;
    /** Stops the agents and the server. */
    close(): Promise<void>;
}

/** Makes the demo's backend. It answers only requests addressed to this computer by name
 *  (`localhost`, `127.0.0.1`) from its own pages, because they can run commands and the library's
 *  backend does no authentication. */
export async function makeDemoServer(options: DemoServerOptions): Promise<DemoServer> {
    const { dataDir, defaultFolder, cliHarnesses } = options;
    const settingsFile = path.join(dataDir, 'settings.json');
    let settings = await loadDemoSettings(settingsFile);
    const backend = makeBackend({
        dataDir,
        defaultFolder,
        // `settings.json` is the demo's own
        settingsStorage: makeFileSettingsStorage(path.join(dataDir, 'chat-settings.json')),
        harnesses: listHarnesses(settings, cliHarnesses),
        plugins: [makeQuestionPlugin(), makeHtmlPreviewPlugin(), makeHousekeepingPlugin()],
    });

    const router = new Router();
    let settingsWrite = Promise.resolve();
    router.add('GET', API_PATHS.settings, (_req, res) => sendJson(res, 200, settings));
    router.add('PUT', API_PATHS.settings, async (req, res) => {
        const next = await readJson<DemoSettings>(req);
        if (!Array.isArray(next?.harnesses) || !next.openai || !next.anthropic) {
            throw new RangeError('These are not the demo\'s settings.');
        }
        settings = next;
        void backend.engine.setHarnesses(listHarnesses(next, cliHarnesses)).catch(() => undefined);
        const write = settingsWrite.then(() => saveDemoSettings(settingsFile, next));
        settingsWrite = write.catch(() => {});
        await write;
        sendJson(res, 200, { ok: true });
    });

    const sockets = new WebSocketServer({ noServer: true });
    const server = createServer((req, res) => void handle(req, res));
    // Other upgrades (e.g. Vite's live reload) are left to their own listeners
    server.on('upgrade', (req, socket, head) => {
        if (getUrl(req).pathname === API_PATHS.engine) {
            if (isFromLocalPage(req)) {
                sockets.handleUpgrade(req, socket, head, ws => backend.serve(ws));
            } else {
                socket.destroy();
            }
        }
    });

    return {
        server,
        async close() {
            await backend.close();
            for (const socket of sockets.clients) {
                socket.terminate();
            }
            const closed = new Promise(resolve => server.close(resolve));
            server.closeAllConnections();
            await closed;
        },
    };

    async function handle(req: IncomingMessage, res: ServerResponse) {
        if (getUrl(req).pathname.startsWith('/api/')) {
            if (!isFromLocalPage(req)) {
                sendHttpError(res, new HttpError(403, 'The demo server answers only its own pages on this computer.'));
            } else if (!await router.handle(req, res)) {
                sendHttpError(res, new HttpError(404, 'No such API route.'));
            }
        } else if (options.servePage) {
            options.servePage(req, res);
        } else {
            sendHttpError(res, new HttpError(404, 'Not found.'));
        }
    }
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Checks that `req` names this computer as its host (which defeats DNS rebinding) and, if it
 *  comes from a page, that the page is one of ours. */
function isFromLocalPage(req: IncomingMessage): boolean {
    const host = req.headers.host ?? '';
    const origin = req.headers.origin;
    return LOCAL_HOSTNAMES.has(host.replace(/:\d+$/, '')) && (!origin || origin === `http://${host}`);
}
