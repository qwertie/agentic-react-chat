import { getTurnText } from '../turns.js';
import type { ChatTurn, ThreadAnnotations, ThreadMeta, ThreadStore } from '../types.js';
import { decodeText, encodeText, hashText } from './encoding.js';
import { isLostPicture, loadPictures, savePictures } from './picture-files.js';
import type { StoreFiles } from './store-files.js';
import {
    derivePreviewFromTurns, makeEmptyAnnotations, pruneAnnotationsForTurns, sliceThreadWindow, sortAndFilterThreads,
} from './thread-data.js';
import { searchThreadList } from './thread-search.js';
import { TurnLog } from './turn-log.js';

/** How many conversations' turns are kept in memory. */
const MAX_OPEN_LOGS = 8;
const MAX_NAME_CHARS = 40;

/** A conversation's folder, and what is known of its contents. */
interface Conversation {
    folder: string;
    /** Absent for turns saved without metadata. */
    meta?: ThreadMeta;
    /** Its turns' text, for searches. */
    searchTurns?: readonly ChatTurn[];
}

/** Makes a `ThreadStore` that keeps each conversation in a folder of its own in `files`:
 *
 *      <working folder's name>-<hash of its path>/
 *          <start of the conversation>-<hash of its id>/
 *              meta.json     the `ThreadMeta`
 *              notes.json    the `ThreadAnnotations`
 *              turns.1.jsonl, work.1.gz, pending.json    the turns (see turn-log.ts)
 *              pictures/     its pictures, named by their content
 *              subagents/    the conversations of its subagents, in folders like this one
 *
 *  So each project's conversations are together, to see how much space they take, and each
 *  conversation can be deleted or copied elsewhere. It keeps its folder if its working folder
 *  changes. All metadata and the turns used last are kept in memory. */
export function makeFolderStore(files: StoreFiles): ThreadStore {
    let conversations: Promise<Map<string, Conversation>> | undefined;
    /** The turns of the conversations used last, latest last. */
    const logs = new Map<string, TurnLog>();
    let queue: Promise<unknown> = Promise.resolve();

    return {
        listThreads: options => run(async all => (
            sortAndFilterThreads(getMetas(all), options?.includeArchived).map(meta => ({ ...meta }))
        )),
        getThreadMeta: id => run(async all => {
            const meta = all.get(id)?.meta;
            return meta && { ...meta };
        }),
        saveThreadMeta: meta => run(async all => {
            const conversation = all.get(meta.id) ?? { folder: findFolder(all, meta) };
            await saveMeta(conversation, { ...meta });
            all.set(meta.id, conversation);
        }),
        deleteThread: id => run(async all => {
            const folder = all.get(id)?.folder;
            if (folder !== undefined) {
                await files.remove(folder);
                for (const [other, conversation] of [...all]) {
                    if (other === id || conversation.folder.startsWith(`${folder}/`)) {
                        all.delete(other);
                        logs.delete(other);
                    }
                }
            }
        }),
        loadWindow: (id, options) => run(async all => {
            const log = await openLog(all, id);
            const { turns, ...window } = sliceThreadWindow(log?.outlines ?? [], options);
            const { startIndex } = window;
            return { ...window, turns: await log?.load(startIndex, startIndex + turns.length) ?? [] };
        }),
        loadAllTurns: id => run(async all => await (await openLog(all, id))?.load() ?? []),
        saveTurns: (id, turns) => run(async all => {
            if (!all.has(id)) {
                all.set(id, { folder: findFolder(all, { id, title: '' }) });
            }
            const conversation = all.get(id)!;
            const log = (await openLog(all, id))!;
            if (log.length === 0) {
                await nameFolder(all, conversation, log, turns);
            }
            await log.save(turns);
            conversation.searchTurns = undefined;
            const { meta } = conversation;
            if (meta && meta.turnCount !== log.length) {
                await saveMeta(conversation, { ...meta, turnCount: log.length });
            }
        }),
        truncateFrom: (id, turnId) => run(async all => {
            const log = await openLog(all, id);
            const index = log?.outlines.findIndex(turn => turn.id === turnId) ?? -1;
            if (!log || index < 0) {
                return undefined;
            }
            const removed = await log.load(index);
            await log.truncate(index);
            const conversation = all.get(id)!;
            conversation.searchTurns = undefined;
            const annotations = await loadNotes(conversation);
            const removedIds = new Set(removed.map(turn => turn.id));
            await saveNotes(conversation, pruneAnnotationsForTurns(annotations, removedIds));
            const { meta } = conversation;
            if (meta) {
                const preview = derivePreviewFromTurns(log.outlines);
                await saveMeta(conversation, { ...meta, turnCount: log.length, preview });
            }
            return removed[0];
        }),
        searchThreads: (query, options) => run(async all => {
            const metas = sortAndFilterThreads(getMetas(all), options?.includeArchived);
            for (const { id } of query.trim() ? metas : []) {
                const conversation = all.get(id)!;
                conversation.searchTurns ??= ((logs.get(id) ?? await TurnLog.open(files, conversation.folder)).outlines)
                    .map(turn => ({ ...turn, parts: turn.parts.filter(part => part.kind === 'text') }));
            }
            return searchThreadList(metas, id => all.get(id)?.searchTurns ?? [], query);
        }),
        loadAnnotations: id => run(async all => {
            const conversation = all.get(id);
            return conversation ? loadNotes(conversation) : makeEmptyAnnotations();
        }),
        saveAnnotations: (id, annotations) => run(async all => {
            const conversation = all.get(id);
            if (conversation) {
                await saveNotes(conversation, annotations);
            }
        }),
    };

    /** Runs `action` after earlier calls. If it fails, forgets what is in memory, which may then
     *  differ from the files. */
    function run<T>(action: (all: Map<string, Conversation>) => Promise<T>): Promise<T> {
        const running = queue.then(() => (files.lock ? files.lock(runCore) : runCore(false)));
        queue = running.catch(() => undefined);
        return running;

        async function runCore(isStale: boolean) {
            try {
                if (isStale) {
                    forget();
                }
                conversations ??= loadConversations(files);
                return await action(await conversations);
            } catch (error) {
                forget();
                throw error;
            }
        }
    }

    function forget() {
        conversations = undefined;
        logs.clear();
    }

    async function openLog(all: ReadonlyMap<string, Conversation>, id: string): Promise<TurnLog | undefined> {
        const conversation = all.get(id);
        if (!conversation) {
            return undefined;
        }
        const log = logs.get(id) ?? await TurnLog.open(files, conversation.folder);
        logs.delete(id);
        logs.set(id, log);
        for (const old of logs.keys()) {
            if (logs.size <= MAX_OPEN_LOGS) {
                break;
            }
            logs.delete(old);
        }
        return log;
    }

    /** Renames the folder of a conversation that is getting its first turns after its first prompt
     *  and the working folder of that. */
    async function nameFolder(
        all: ReadonlyMap<string, Conversation>,
        conversation: Conversation,
        log: TurnLog,
        turns: readonly ChatTurn[],
    ): Promise<void> {
        const { meta, folder } = conversation;
        const prompt = turns.find(turn => turn.role === 'user');
        if (meta && prompt) {
            const title = meta.titleManual || meta.parentId !== undefined ? meta.title : getTurnText(prompt);
            const workingFolder = prompt.workingFolder ?? meta.workingFolder;
            const target = findFolder(all, { ...meta, title, workingFolder });
            if (target !== folder) {
                // Another program (e.g. a virus scanner) may be using a file; then the old name will do
                await files.move(folder, target).then(() => {
                    conversation.folder = target;
                    log.folder = target;
                }, () => undefined);
            }
        }
    }

    async function saveMeta(conversation: Conversation, meta: ThreadMeta): Promise<void> {
        await writeJson(conversation, 'meta.json', meta);
        conversation.meta = meta;
    }

    async function loadNotes(conversation: Conversation): Promise<ThreadAnnotations> {
        const notes = await readJson<ThreadAnnotations>(files, conversation.folder, 'notes.json');
        return notes?.draft
            ? { ...notes, draft: { ...notes.draft, pictures: notes.draft.pictures.filter(p => !isLostPicture(p.url)) } }
            : notes ?? makeEmptyAnnotations();
    }

    function saveNotes(conversation: Conversation, notes: ThreadAnnotations): Promise<void> {
        return writeJson(conversation, 'notes.json', notes);
    }

    async function writeJson({ folder }: Conversation, name: string, value: unknown): Promise<void> {
        const saved = await savePictures(files, `${folder}/pictures`, value);
        await files.write(`${folder}/${name}`, encodeText(JSON.stringify(saved)));
    }
}

/** Finds the conversations in `files` and reads their metadata. */
async function loadConversations(files: StoreFiles): Promise<Map<string, Conversation>> {
    const all = new Map<string, Conversation>();
    const projects = await files.list('');
    await Promise.all(projects.map(project => loadFolder(project)));
    return all;

    async function loadFolder(parent: string): Promise<void> {
        for (const name of await files.list(parent).catch(() => [])) {
            const folder = `${parent}/${name}`;
            const meta = await readJson<ThreadMeta>(files, folder, 'meta.json').catch(error => {
                console.warn(`Skipped the conversation in ${folder}, whose meta.json can't be read:`, error);
                return undefined;
            });
            if (meta) {
                all.set(meta.id, { folder, meta });
                await loadFolder(`${folder}/subagents`);
            }
        }
    }
}

async function readJson<T>(files: StoreFiles, folder: string, name: string): Promise<T | undefined> {
    const bytes = await files.read(`${folder}/${name}`);
    return bytes && loadPictures(files, `${folder}/pictures`, JSON.parse(decodeText(bytes)) as T);
}

/** Picks the folder of a new conversation: in that of its parent, or else of its working folder. */
function findFolder(
    all: ReadonlyMap<string, Conversation>,
    meta: Pick<ThreadMeta, 'id' | 'title' | 'workingFolder' | 'parentId'>,
): string {
    const parent = meta.parentId === undefined ? undefined : all.get(meta.parentId);
    return `${parent ? `${parent.folder}/subagents` : getProjectFolder(meta.workingFolder)}/`
        + `${makeFileName(meta.title)}-${hashText(meta.id, 10)}`;
}

function getProjectFolder(workingFolder: string | undefined): string {
    if (!workingFolder) {
        return 'no-folder';
    }
    const path = workingFolder.replace(/[\\/]+$/, '');
    // Windows ignores case, and accepts both kinds of slashes
    const key = /^[a-z]:|^\\\\/i.test(path) ? path.toLowerCase().replaceAll('/', '\\') : path;
    return `${makeFileName(key.split(/[\\/]/).at(-1) ?? '')}-${hashText(key, 8)}`;
}

/** Makes a short name that is allowed on every file system from the start of `text`. */
function makeFileName(text: string): string {
    const words = text.slice(0, MAX_NAME_CHARS * 2).match(/[\p{L}\p{N}_]+/gu) ?? [];
    return words.join('-').slice(0, MAX_NAME_CHARS).replace(/-$/, '') || 'chat';
}

function getMetas(all: ReadonlyMap<string, Conversation>): ThreadMeta[] {
    return [...all.values()].flatMap(conversation => conversation.meta ?? []);
}
