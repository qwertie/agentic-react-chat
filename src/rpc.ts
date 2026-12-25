import { parseSocketMessage, type MessageSocket } from './socket.js';

// Calls functions on the other side of a `MessageSocket`, and receives events from there.

type RpcMessage =
    | { call: number; method: string; args: unknown[] }
    /** Asks to stop working on a call, which is answered all the same. */
    | { cancel: number }
    | { reply: number; result?: unknown; error?: string }
    | { event: unknown };

/** The functions that `serveRpc` offers, by name. Their arguments come from the other side, so they
 *  can be anything that JSON can hold (but `undefined` instead of `null` for a whole argument). */
export type RpcMethods = Readonly<Record<string, (...args: never[]) => unknown>>;

/** The side of a socket that serves calls. */
export interface RpcServer {
    /** Sends an event to the client. */
    send(event: unknown): void;
}

/** Runs the calls that arrive on `socket` with `getMethod(name)`, which may return `undefined` or
 *  throw to refuse a call. The method's `this` is an `AbortSignal` that tells when the client cancels
 *  the call or disconnects. */
export function serveRpc(
    socket: MessageSocket,
    getMethod: (name: string) => ((this: AbortSignal, ...args: never[]) => unknown) | undefined,
): RpcServer {
    const running = new Map<number, AbortController>();
    socket.addEventListener('message', ({ data }) => {
        const message = tryParse(data);
        if (message && 'call' in message) {
            void run(message.call, message.method, message.args);
        } else if (message && 'cancel' in message) {
            running.get(message.cancel)?.abort();
        }
    });
    socket.addEventListener('close', () => {
        for (const controller of running.values()) {
            controller.abort();
        }
    });
    return { send: event => post(socket, { event }) };

    async function run(id: number, name: string, args: unknown[]): Promise<void> {
        const controller = new AbortController();
        running.set(id, controller);
        try {
            const method = getMethod(name);
            if (!method || !Array.isArray(args)) {
                throw new Error(`Unknown method: ${name}`);
            }
            // JSON turned omitted arguments into nulls
            const given = args.map(arg => arg ?? undefined) as never[];
            post(socket, { reply: id, result: await method.apply(controller.signal, given) });
        } catch (error) {
            post(socket, { reply: id, error: error instanceof Error ? error.message : String(error) });
        } finally {
            running.delete(id);
        }
    }
}

/** The side of a socket that makes calls. */
export interface RpcClient {
    /** Calls a method on the server, giving what it returns or rejecting with its error. Aborting
     *  `signal` tells the method to stop. */
    call<T = void>(method: string, args?: readonly unknown[], signal?: AbortSignal): Promise<T>;
}

/** Makes calls over `socket`. They fail once it closes. */
export function makeRpcClient(socket: MessageSocket, onEvent: (event: unknown) => void): RpcClient {
    const calls = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
    let lastId = 0;
    let isClosed = false;
    socket.addEventListener('message', ({ data }) => {
        const message = tryParse(data);
        if (message && 'reply' in message) {
            const call = calls.get(message.reply);
            calls.delete(message.reply);
            if (message.error === undefined) {
                call?.resolve(message.result);
            } else {
                call?.reject(new Error(message.error));
            }
        } else if (message && 'event' in message) {
            onEvent(message.event);
        }
    });
    socket.addEventListener('close', () => {
        isClosed = true;
        for (const call of calls.values()) {
            call.reject(new ConnectionLostError());
        }
        calls.clear();
    });
    return {
        call<T>(method: string, args: readonly unknown[] = [], signal?: AbortSignal) {
            if (isClosed) {
                return Promise.reject(new ConnectionLostError());
            }
            const id = ++lastId;
            const cancel = () => post(socket, { cancel: id });
            return new Promise<T>((resolve, reject) => {
                calls.set(id, { resolve: result => resolve(result as T), reject });
                post(socket, { call: id, method, args: [...args] });
                if (signal?.aborted) {
                    cancel();
                }
                signal?.addEventListener('abort', cancel, { once: true });
            }).finally(() => signal?.removeEventListener('abort', cancel));
        },
    };
}

/** Fails a call because the connection closed before its answer came. */
export class ConnectionLostError extends Error {
    constructor() {
        super('The connection to the server was lost.');
    }
}

/** Makes a socket that shares `socket` with others: it receives only what the other side sends to
 *  the channel of the same `name`. */
export function makeChannel(socket: MessageSocket, name: string): MessageSocket {
    return {
        send: data => socket.send(JSON.stringify({ channel: name, data })),
        close: () => socket.close(),
        addEventListener(type: 'message' | 'close', listener: ((event: { data: unknown }) => void) & (() => void)) {
            if (type === 'close') {
                socket.addEventListener('close', listener);
                return;
            }
            socket.addEventListener('message', event => {
                const message = tryParse(event.data) as { channel?: unknown; data?: unknown } | undefined;
                if (message?.channel === name) {
                    listener({ data: message.data });
                }
            });
        },
    };
}

function post(socket: MessageSocket, message: RpcMessage): void {
    try {
        socket.send(JSON.stringify(message));
    } catch {
        // It has closed, which its `close` listeners deal with
    }
}

function tryParse(data: unknown): RpcMessage | undefined {
    try {
        const message = parseSocketMessage<RpcMessage>(data);
        return typeof message === 'object' && message !== null ? message : undefined;
    } catch {
        return undefined;
    }
}
