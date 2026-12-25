import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { RemoteScriptResult, RemoteWorkspaceTransport } from '../plugins/remote-workspace.js';
import type { WorkspaceFileEntry, WorkspaceSearchHit } from '../types.js';

/** Folders that listings and searches skip. */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.next', '__pycache__']);
const MAX_LIST_ENTRIES = 2000;
const MAX_SEARCH_HITS = 200;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_READ_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SCRIPT_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;
const MAX_SCRIPT_TIMEOUT_MS = 300_000;

type ReadResult = { content: string; encoding?: 'utf8' | 'base64'; error?: string };

/** Makes the transport of a `makeRemoteWorkspacePlugin` whose folders are this computer's.
 *  Relative paths resolve in the call's working folder, or in `defaultFolder` if it names none.
 *  Absolute paths are allowed too, since an agent that can run scripts can use any file. */
export function makeNodeWorkspace(options: { defaultFolder: string }): RemoteWorkspaceTransport {
    return {
        async listFiles(prefix = '', workingFolder) {
            const start = prefix.replace(/\\/g, '/').replace(/^\/+/, '');
            const files: WorkspaceFileEntry[] = [];
            for await (const file of walkFiles(getFolder(workingFolder))) {
                if (file.path.startsWith(start)) {
                    files.push({ path: file.path, size: file.size, updatedAt: file.updatedAt });
                }
                if (files.length >= MAX_LIST_ENTRIES) {
                    break;
                }
            }
            return files;
        },
        async readFiles(paths, workingFolder) {
            const files: Record<string, ReadResult> = {};
            for (const file of paths) {
                files[file] = await readWorkspaceFile(path.resolve(getFolder(workingFolder), file))
                    .catch(error => ({ content: '', error: (error as Error).message }));
            }
            return files;
        },
        async writeFiles(files, workingFolder) {
            const results: Record<string, { ok: boolean; error?: string }> = {};
            for (const { path: name, content, encoding } of files) {
                const full = path.resolve(getFolder(workingFolder), name);
                try {
                    await mkdir(path.dirname(full), { recursive: true });
                    await writeFile(full, encoding === 'base64' ? Buffer.from(content, 'base64') : content);
                    results[name] = { ok: true };
                } catch (error) {
                    results[name] = { ok: false, error: (error as Error).message };
                }
            }
            return results;
        },
        deleteFile: (file, workingFolder) => unlink(path.resolve(getFolder(workingFolder), file)),
        async searchWorkspace(query, workingFolder) {
            return query.trim() ? searchFolder(getFolder(workingFolder), query.trim()) : [];
        },
        getBranch: workingFolder => getGitBranch(getFolder(workingFolder)),
        runScript({ code, language, workingFolder, timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS, signal }) {
            const timeout = Math.min(Math.max(1000, timeoutMs), MAX_SCRIPT_TIMEOUT_MS);
            return runNodeScript(code, language === 'ts' ? 'mts' : 'mjs', getFolder(workingFolder), timeout, signal);
        },
    };

    // Every method finds its folder the same way, so a file the agent saves is where a preview looks
    function getFolder(folder: string | undefined): string {
        return path.resolve(folder?.trim() ? folder : options.defaultFolder);
    }
}

/** Gets the git branch checked out in `folder`, or `undefined` if it isn't in a repository or has
 *  no branch checked out. */
async function getGitBranch(folder: string): Promise<string | undefined> {
    const result = await promisify(execFile)('git', ['branch', '--show-current'], { cwd: folder, timeout: 5000 })
        .catch(() => undefined);
    return result?.stdout.trim() || undefined;
}

/** Reads a file as UTF-8, or as base64 if it looks binary (has a zero byte near the start). */
async function readWorkspaceFile(file: string): Promise<ReadResult> {
    const info = await stat(file);
    if (!info.isFile()) {
        throw new Error('Path is not a regular file.');
    }
    if (info.size > MAX_READ_FILE_BYTES) {
        throw new Error(`File exceeds ${MAX_READ_FILE_BYTES >> 20} MiB limit.`);
    }
    const raw = await readFile(file);
    return raw.subarray(0, 8000).includes(0)
        ? { content: raw.toString('base64'), encoding: 'base64' }
        : { content: raw.toString('utf8'), encoding: 'utf8' };
}

/** Finds `query` (ignoring case) in the paths and text files under `root`. */
async function searchFolder(root: string, query: string): Promise<WorkspaceSearchHit[]> {
    const hits: WorkspaceSearchHit[] = [];
    const needle = query.toLowerCase();
    for await (const file of walkFiles(root)) {
        if (file.path.toLowerCase().includes(needle)) {
            hits.push({ path: file.path, line: 1, preview: file.path });
        }
        const raw = file.size <= MAX_SEARCH_FILE_BYTES ? await readFile(file.full).catch(() => undefined) : undefined;
        if (raw && !raw.subarray(0, 4000).includes(0)) {
            const lines = raw.toString('utf8').split(/\r?\n/);
            for (let i = 0; i < lines.length && hits.length < MAX_SEARCH_HITS; i++) {
                const column = lines[i].toLowerCase().indexOf(needle);
                if (column >= 0) {
                    hits.push({ path: file.path, line: i + 1, column: column + 1,
                        preview: lines[i].trim().slice(0, 180) });
                }
            }
        }
        if (hits.length >= MAX_SEARCH_HITS) {
            break;
        }
    }
    return hits;
}

/** Yields the files under `root` (skipping `SKIP_DIRS`), with paths relative to `root` and
 *  separated by `/`. */
async function* walkFiles(root: string, dir = root): AsyncGenerator<{ path: string; full: string; size: number;
    updatedAt: number }> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) {
                yield* walkFiles(root, full);
            }
        } else {
            const info = await stat(full).catch(() => undefined);
            if (info?.isFile()) {
                yield { path: path.relative(root, full).replace(/\\/g, '/'), full, size: info.size,
                    updatedAt: info.mtimeMs };
            }
        }
    }
}

/** Runs `code` with this server's Node in `cwd`, stopping it after `timeoutMs` or when `signal`
 *  aborts. */
async function runNodeScript(code: string, ext: 'mjs' | 'mts', cwd: string, timeoutMs: number,
    signal?: AbortSignal): Promise<RemoteScriptResult> {
    const started = Date.now();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'arc-script-'));
    const scriptPath = path.join(tmpDir, `script.${ext}`);
    await writeFile(scriptPath, code, 'utf8');
    try {
        return await new Promise(resolve => {
            const child = spawn(process.execPath, [scriptPath], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
            const stdout = makeCappedCollector(MAX_SCRIPT_OUTPUT_BYTES);
            const stderr = makeCappedCollector(MAX_SCRIPT_OUTPUT_BYTES);
            let stopReason: string | undefined;
            const timer = setTimeout(() => stop(`Timed out after ${timeoutMs} ms.`), timeoutMs);
            const cancel = () => stop('Cancelled.');
            signal?.addEventListener('abort', cancel, { once: true });
            if (signal?.aborted) {
                cancel();
            }
            child.stdout.on('data', stdout.push);
            child.stderr.on('data', stderr.push);
            child.on('error', error => finish(null, error.message));
            child.on('close', exitCode => finish(exitCode, stopReason));

            function stop(reason: string) {
                stopReason = reason;
                child.kill();
                setTimeout(() => child.kill('SIGKILL'), 2000).unref();
            }

            function finish(exitCode: number | null, error: string | undefined) {
                clearTimeout(timer);
                signal?.removeEventListener('abort', cancel);
                const ok = exitCode === 0 && !error;
                const errText = stderr.finish();
                resolve({
                    ok,
                    stdout: stdout.finish() || undefined,
                    stderr: errText || undefined,
                    error: error ?? (!ok && !errText ? `Exited with code ${exitCode}` : undefined),
                    ms: Date.now() - started,
                });
            }
        });
    } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
}

function makeCappedCollector(limitBytes: number) {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    return {
        push(chunk: Buffer) {
            const kept = chunk.subarray(0, limitBytes - bytes);
            truncated ||= kept.length < chunk.length;
            bytes += kept.length;
            if (kept.length) {
                chunks.push(kept);
            }
        },
        finish() {
            const text = Buffer.concat(chunks).toString('utf8').trimEnd();
            return truncated ? `${text}\n[output truncated after ${limitBytes >> 20} MiB]` : text;
        },
    };
}
