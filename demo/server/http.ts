// Small HTTP helpers for `node:http` servers. They follow the conventions of Strataq's server
// (`app/src/server/http.ts`), so that route modules written for one work in the other.
import type { IncomingMessage, ServerResponse } from 'node:http';

/** An error that `Router` answers with its status code and message. */
export class HttpError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/** Handles one request. */
export type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;

/** Dispatches requests to handlers by method and exact path. A handler's thrown `HttpError`
 *  becomes that status; a `RangeError`, `TypeError` or `SyntaxError` becomes 400 (a bad request);
 *  anything else 500. */
export class Router {
    private readonly routes = new Map<string, Handler>();

    add(method: string, pathname: string, handler: Handler): this {
        this.routes.set(`${method} ${pathname}`, handler);
        return this;
    }

    /** Handles a request; returns false if no route matches it. */
    async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
        const handler = this.routes.get(`${req.method} ${getUrl(req).pathname}`);
        if (!handler) {
            return false;
        }
        try {
            await handler(req, res);
        } catch (error) {
            sendHttpError(res, error);
        }
        return true;
    }
}

/** Parses the URL of a request (its host is a placeholder). */
export function getUrl(req: IncomingMessage): URL {
    return new URL(req.url ?? '/', 'http://x');
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
}

/** Answers a failed request with a status that suits `error` and its message as plain text . */
export function sendHttpError(res: ServerResponse, error: unknown): void {
    const status = error instanceof HttpError ? error.status
        : error instanceof RangeError || error instanceof TypeError || error instanceof SyntaxError ? 400 : 500;
    if (status === 500) {
        console.error(error);
    }
    if (res.headersSent) {
        res.end();
    } else {
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(error instanceof Error ? error.message : String(error));
    }
}

/** Reads a request's JSON body, refusing bodies over `limit` bytes. */
export async function readJson<T>(req: IncomingMessage, limit = 64 << 20): Promise<T> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limit) {
            throw new HttpError(413, `The request body is larger than ${limit >> 20} MiB.`);
        }
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
    } catch {
        throw new HttpError(400, 'The request body is not valid JSON.');
    }
}
