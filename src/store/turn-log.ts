import type { ChatTurn, ImageAttachment, TurnPart } from '../types.js';
import { decodeText, encodeText, gunzip, gzip, hashText } from './encoding.js';
import { isLostPicture, loadPictures, savePictures } from './picture-files.js';
import { concatBytes, type StoreFiles } from './store-files.js';
import { formatSize, mapStrings, type JsonPath } from './stored-strings.js';

// A conversation's turns are stored in its folder as
//   turns.1.jsonl    one JSON `LogLine` per line, usually one for each finished part of a turn.
//   work.1.gz        "busywork": the long strings of tool calls and reasoning, of which the lines
//                    keep only the start. It consists of pieces that are compressed separately.
//   pending.json     what isn't in those files yet (`Pending`), rewritten on each save.
//   pictures/        see `savePictures`.
// The turns and work files are only appended to (except by a rewind). A compaction starts new ones
// (turns.2.jsonl...), so that older ones can be deleted without losing what the agent has in
// context. Work files can be deleted too: the agent is then told what it lost.

/** Longest string of a tool call or reasoning that is kept whole in the turns file. */
const MAX_INLINE_BYTES = 255;
/** How much of a longer string the turns file keeps. */
const HEAD_BYTES = 200;
/** Busywork is compressed once there is this much, as short texts compress badly by themselves,
 *  or this much at the end of a turn. */
const PIECE_CHARS = 65536;
const MIN_PIECE_CHARS = 8192;

type TurnFields = Omit<ChatTurn, 'parts'>;

/** Where a string is that a line has only the start of: its place in the part, and its place in a
 *  piece of the work file. */
type WorkRef = [path: JsonPath, piece: number, start: number, length: number, bytes: number];

/** A line of a turns file. */
type LogLine =
    /** Names the turn that the next lines are about, with its fields. `from` is set where the turn
     *  starts, or continues in a new file, and is the number of its first part there. */
    | { turn: TurnFields; from?: number }
    /** Adds a part, or replaces part `i`. */
    | { part: TurnPart; i?: number; work?: WorkRef[] }
    /** Removes the parts from number `length` on. */
    | { length: number }
    /** Tells where the next piece of the work file is, and its length once decompressed. */
    | { piece: Piece };

/** `hash` (of the decompressed text) tells whether it is still there: a work file may be deleted and
 *  then written again. */
type Piece = [offset: number, bytes: number, chars: number, hash: string];

/** The contents of `pending.json`. */
interface Pending {
    /** The number and size of the turns file when this was written. If the file has grown since (as
     *  the app crashed in between), its lines are newer than `parts`. */
    segment: number;
    size: number;
    /** The next piece of the work file, uncompressed. */
    work: string;
    /** The parts of the turn in progress from number `from` on, which may still change. */
    turnId?: string;
    from?: number;
    parts?: readonly TurnPart[];
}

interface Entry {
    turn: ChatTurn;
    /** The number of the first part of `turn`, if a deleted turns file had the ones before. */
    base: number;
    /** How many of its parts the turns files have, and how many of those are up to date there; newer
     *  versions of the others are in `pending.json`. */
    logged: number;
    settled: number;
    /** Where its first and last lines are. */
    start: Position;
    end: Position;
    /** Whether `turn` has its long strings and pictures. */
    isComplete: boolean;
    /** The strings to load from the work files, by index of their part. */
    work: Map<number, { segment: number; refs: WorkRef[] }>;
}

interface Position {
    segment: number;
    offset: number;
}

/** The turns of a conversation, as stored in the files of its folder. */
export class TurnLog {
    private readonly entries: Entry[] = [];
    /** The number of the turns file in use, and its size with `lines`. */
    private segment = 1;
    private size = 0;
    /** The pieces of each work file, by its number, and where the turns file mentions them. */
    private readonly pieces = new Map<number, { piece: Piece; offset: number }[]>();
    /** Lines to append to the turns file. */
    private lines: Uint8Array[] = [];
    /** The next piece of the work file. */
    private work = '';
    /** The turn that added lines are about. */
    private current: Entry | undefined;
    /** The turn whose last parts are in `pending.json`. */
    private unfinished: Entry | undefined;

    private constructor(private readonly files: StoreFiles, public folder: string) {}

    /** Reads the turns in `folder`, which needn't exist. */
    static async open(files: StoreFiles, folder: string): Promise<TurnLog> {
        const log = new TurnLog(files, folder);
        const names = await files.list(folder);
        const segments = names.flatMap(name => /^turns\.(\d+)\.jsonl$/.exec(name)?.[1] ?? []).map(Number);
        for (const segment of segments.sort((a, b) => a - b)) {
            await log.readSegment(segment);
        }
        if (names.includes('pending.json')) {
            log.readPending(JSON.parse(decodeText(await files.read(`${folder}/pending.json`) ?? encodeText('{}'))));
        }
        return log;
    }

    get length(): number {
        return this.entries.length;
    }

    /** The turns with their text, but not all of their tool calls and reasoning (see `load`). */
    get outlines(): readonly ChatTurn[] {
        return this.entries.map(entry => entry.turn);
    }

    /** Loads the turns from index `start` to `end`. */
    async load(start = 0, end = this.entries.length): Promise<ChatTurn[]> {
        const entries = this.entries.slice(start, end);
        await this.complete(entries);
        return entries.map(entry => mapStrings(entry.turn, text => text));
    }

    /** Adds or updates turns. If it fails, the log must be opened again. */
    async save(turns: readonly ChatTurn[]): Promise<void> {
        for (const turn of mapStrings(turns, text => text)) {
            let entry = this.entries.find(item => item.turn.id === turn.id);
            if (entry) {
                await this.complete([entry]);
            }
            if (this.unfinished && this.unfinished !== entry) {
                // Only one turn can be in `pending.json`
                await this.logTurn(this.unfinished, this.unfinished.turn, true);
            }
            if (!entry) {
                entry = this.addEntry(getFields(turn), 0, { segment: this.segment, offset: this.size }, true);
                this.addTurnLine(entry, await this.savePictures(getFields(turn)), 0);
            }
            await this.logTurn(entry, turn, turn.role === 'user' || turn.completedAt !== undefined);
        }
        if (!this.unfinished && this.work.length >= MIN_PIECE_CHARS) {
            await this.writePiece();
        }
        await this.writeLines();
        await this.writePending();
    }

    /** Removes the turn at `index` and those after it. If it fails, the log must be opened again. */
    async truncate(index: number): Promise<void> {
        const cut = this.entries[index].start;
        const kept = this.entries.slice(0, index);
        // Lines about the turns kept may be after the cut, e.g. how a background subagent ended
        const changed = kept.filter(({ end }) => end.segment > cut.segment
            || (end.segment === cut.segment && end.offset >= cut.offset));
        await this.complete(changed);
        if (cut.segment < this.segment) {
            this.work = '';
        }
        for (; this.segment > cut.segment; this.segment--) {
            await this.files.remove(this.getPath('turns'));
            await this.files.remove(this.getPath('work'));
            this.pieces.delete(this.segment);
        }
        await this.files.truncate(this.getPath('turns'), cut.offset);
        this.size = cut.offset;
        this.current = undefined;
        this.unfinished = undefined;
        this.entries.length = index;
        for (const item of this.pieces.get(cut.segment) ?? []) {
            if (item.offset >= cut.offset) {
                item.offset = this.addLine({ piece: item.piece });
            }
        }
        for (const entry of changed) {
            const { turn } = entry;
            this.addTurnLine(entry, await this.savePictures(getFields(turn)));
            // The surviving lines may describe a longer, older version of this turn.
            await this.addLineAbout(entry, { length: entry.base });
            entry.turn = { ...turn, parts: [] };
            entry.logged = entry.settled = 0;
            await this.logTurn(entry, turn, true);
        }
        await this.writeLines();
        await this.writePending();
    }

    /** Adds lines that make the stored version of `entry` into `turn`, except for its last parts if
     *  they may still change and `isFinished` isn't set. */
    private async logTurn(entry: Entry, turn: ChatTurn, isFinished: boolean): Promise<void> {
        const old = entry.turn;
        const { parts } = turn;
        const finished = isFinished ? parts.length : countFinishedParts(parts);
        entry.turn = { ...turn };
        if (!isSame(getFields(turn), getFields(old))) {
            this.addTurnLine(entry, await this.savePictures(getFields(turn)));
        }
        if (parts.length < entry.logged) {
            await this.addLineAbout(entry, { length: entry.base + parts.length });
            entry.logged = parts.length;
        }
        for (let i = 0; i < finished; i++) {
            if (i >= entry.settled || !isSame(old.parts[i], parts[i])) {
                await this.addPart(entry, i);
            }
        }
        entry.settled = finished;
        if (finished < parts.length) {
            this.unfinished = entry;
        } else if (this.unfinished === entry) {
            this.unfinished = undefined;
        }
    }

    private async addPart(entry: Entry, i: number): Promise<void> {
        const isNew = i >= entry.logged;
        if (isNew && entry.turn.parts[i].kind === 'compaction') {
            await this.writePiece();
            await this.writeLines();
            this.segment++;
            this.size = 0;
            this.addTurnLine(entry, await this.savePictures(getFields(entry.turn)), entry.base + i);
        }
        const part = await this.savePictures(entry.turn.parts[i]);
        const work: WorkRef[] = [];
        const piece = this.getPieces().length;
        const outline = part.kind !== 'tool' && part.kind !== 'reasoning' ? part : mapStrings(part, (text, path) => {
            const bytes = encodeText(text);
            if (bytes.length <= MAX_INLINE_BYTES) {
                return text;
            }
            work.push([path, piece, this.work.length, text.length, bytes.length]);
            this.work += `${text}\n`;
            let end = HEAD_BYTES;
            while ((bytes[end] & 0xc0) === 0x80) {
                end--;
            }
            return decodeText(bytes.subarray(0, end));
        });
        await this.addLineAbout(entry, {
            part: outline,
            ...!isNew && { i: entry.base + i },
            ...work.length > 0 && { work },
        });
        entry.logged = Math.max(entry.logged, i + 1);
        if (this.work.length >= PIECE_CHARS) {
            await this.writePiece();
        }
    }

    /** Adds `line` about `entry`, after a line that names its turn if the last line named another. */
    private async addLineAbout(entry: Entry, line: LogLine): Promise<void> {
        if (this.current !== entry) {
            this.addTurnLine(entry, await this.savePictures(getFields(entry.turn)));
        }
        entry.end = { segment: this.segment, offset: this.addLine(line) };
    }

    private addTurnLine(entry: Entry, turn: TurnFields, from?: number): void {
        entry.end = { segment: this.segment, offset: this.addLine({ turn, from }) };
        this.current = entry;
    }

    /** Adds a line to the turns file (see `writeLines`), returning where it starts. */
    private addLine(line: LogLine): number {
        const offset = this.size;
        const bytes = encodeText(`${JSON.stringify(line)}\n`);
        this.lines.push(bytes);
        this.size += bytes.length;
        return offset;
    }

    private async writeLines(): Promise<void> {
        if (this.lines.length > 0) {
            await this.files.append(this.getPath('turns'), concatBytes(this.lines));
            this.lines = [];
        }
    }

    /** Compresses the busywork so far and appends it to the work file. */
    private async writePiece(): Promise<void> {
        if (this.work) {
            const bytes = await gzip(this.work);
            const start = await this.files.append(this.getPath('work'), bytes);
            const piece: Piece = [start, bytes.length, this.work.length, hashText(this.work)];
            this.getPieces().push({ piece, offset: this.addLine({ piece }) });
            this.work = '';
        }
    }

    private async writePending(): Promise<void> {
        const { segment, size, work, unfinished } = this;
        const path = `${this.folder}/pending.json`;
        if (!work && !unfinished) {
            await this.files.remove(path);
            return;
        }
        const pending: Pending = { segment, size, work, ...unfinished && {
            turnId: unfinished.turn.id,
            from: unfinished.settled,
            parts: await this.savePictures(unfinished.turn.parts.slice(unfinished.settled)),
        } };
        await this.files.write(path, encodeText(JSON.stringify(pending)));
    }

    private async readSegment(segment: number): Promise<void> {
        this.segment = segment;
        this.current = undefined;
        const bytes = await this.files.read(this.getPath('turns')) ?? new Uint8Array();
        let start = 0;
        for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
            this.readLine(JSON.parse(decodeText(bytes.subarray(start, end))) as LogLine, { segment, offset: start });
            start = end + 1;
        }
        this.size = start;
        if (start < bytes.length) {
            // The app crashed while it wrote the last line
            await this.files.truncate(this.getPath('turns'), start);
        }
    }

    private readLine(line: LogLine, position: Position): void {
        if ('piece' in line) {
            this.getPieces().push({ piece: line.piece, offset: position.offset });
            return;
        }
        if ('turn' in line) {
            this.current = this.entries.find(item => item.turn.id === line.turn.id)
                // Otherwise it changes a turn whose file was deleted
                ?? (line.from === undefined ? undefined : this.addEntry(line.turn, line.from, position, false));
            if (this.current) {
                this.current.turn = { ...line.turn, parts: this.current.turn.parts };
            }
        }
        const entry = this.current;
        if (!entry) {
            return;
        }
        entry.end = position;
        const parts = [...entry.turn.parts];
        if ('length' in line) {
            parts.length = Math.max(0, line.length - entry.base);
            forgetWorkFrom(entry, parts.length);
        } else if ('part' in line) {
            const i = line.i === undefined ? parts.length : line.i - entry.base;
            if (i < 0) {
                return;
            }
            parts[i] = line.part;
            entry.work.delete(i);
            if (line.work) {
                entry.work.set(i, { segment: position.segment, refs: line.work });
            }
        }
        entry.turn = { ...entry.turn, parts };
        entry.logged = parts.length;
        entry.settled = parts.length;
    }

    private readPending(pending: Partial<Pending>): void {
        const isCurrent = pending.segment === this.segment && pending.size === this.size;
        this.work = isCurrent ? pending.work ?? '' : '';
        const entry = this.entries.find(item => item.turn.id === pending.turnId);
        if (entry && pending.from !== undefined && pending.parts) {
            const from = isCurrent ? pending.from : Math.max(pending.from, entry.logged);
            const parts = [...entry.turn.parts.slice(0, from), ...pending.parts.slice(from - pending.from)];
            entry.turn = { ...entry.turn, parts };
            forgetWorkFrom(entry, from);
            entry.settled = Math.min(from, parts.length);
            this.unfinished = parts.length > entry.settled ? entry : undefined;
        }
    }

    /** Loads the long strings and the pictures of `entries`, if they aren't loaded yet. */
    private async complete(entries: readonly Entry[]): Promise<void> {
        const pieces = new Map<string, Promise<string | undefined>>();
        for (const entry of entries) {
            if (entry.isComplete) {
                continue;
            }
            const parts = [...entry.turn.parts];
            for (const [i, { segment, refs }] of entry.work) {
                const texts = new Map<string, string | number>();
                for (const [path, piece, start, length, bytes] of refs) {
                    const key = `${segment}/${piece}`;
                    pieces.set(key, pieces.get(key) ?? this.readPiece(segment, piece));
                    const text = (await pieces.get(key))?.slice(start, start + length);
                    texts.set(path.join('\n'), text ?? bytes);
                }
                parts[i] = restoreStrings(parts[i], texts);
            }
            const turn = await loadPictures(this.files, this.pictureFolder, { ...entry.turn, parts });
            entry.turn = dropLostPictures(turn);
            entry.work.clear();
            entry.isComplete = true;
        }
    }

    /** Reads a piece of a work file, unless it was deleted. */
    private async readPiece(segment: number, index: number): Promise<string | undefined> {
        const piece = this.pieces.get(segment)?.[index]?.piece;
        if (!piece) {
            return segment === this.segment && index === this.getPieces().length && this.work ? this.work : undefined;
        }
        const [offset, bytes, chars, hash] = piece;
        const data = await this.files.read(this.getPath('work', segment), offset, offset + bytes);
        const text = data?.length === bytes ? await gunzip(data).catch(() => undefined) : undefined;
        return text?.length === chars && hashText(text) === hash ? text : undefined;
    }

    private addEntry(turn: TurnFields, base: number, start: Position, isComplete: boolean): Entry {
        const entry: Entry = {
            turn: { ...turn, parts: [] }, base, logged: 0, settled: 0, start, end: start, isComplete, work: new Map(),
        };
        this.entries.push(entry);
        return entry;
    }

    private savePictures<T>(value: T): Promise<T> {
        return savePictures(this.files, this.pictureFolder, value);
    }

    private get pictureFolder(): string {
        return `${this.folder}/pictures`;
    }

    private getPieces() {
        const pieces = this.pieces.get(this.segment) ?? [];
        this.pieces.set(this.segment, pieces);
        return pieces;
    }

    private getPath(kind: 'turns' | 'work', segment = this.segment): string {
        return `${this.folder}/${kind}.${segment}.${kind === 'turns' ? 'jsonl' : 'gz'}`;
    }
}

/** Discards busywork references for parts replaced or removed while replaying the log. */
function forgetWorkFrom(entry: Entry, from: number): void {
    for (const i of entry.work.keys()) {
        if (i >= from) {
            entry.work.delete(i);
        }
    }
}

/** Counts the parts of a turn in progress before the first that may still change: a tool call that
 *  is running, or the last text. */
function countFinishedParts(parts: readonly TurnPart[]): number {
    const index = parts.findIndex((part, i) => (part.kind === 'tool'
        ? part.call.running
        : (part.kind === 'text' || part.kind === 'reasoning') && i === parts.length - 1));
    return index < 0 ? parts.length : index;
}

/** Whether two values would be stored the same way. */
function isSame(a: unknown, b: unknown): boolean {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function getFields({ parts: _parts, ...fields }: ChatTurn): TurnFields {
    return fields;
}

/** Copies `part` with the strings at the paths in `texts` (joined by newlines), or with a remark of
 *  how much is lost where `texts` has a number of bytes instead. */
function restoreStrings(part: TurnPart, texts: ReadonlyMap<string, string | number>): TurnPart {
    let note: string | undefined;
    const restored = mapStrings(part, (head, path) => {
        const text = texts.get(path.join('\n')) ?? head;
        if (typeof text === 'string') {
            return text;
        }
        const lost = text - encodeText(head).length;
        if (path.join() === 'call,result,text') {
            note = `${formatSize(lost)} that the tool originally returned was deleted from your context.`;
            return head;
        }
        return `${head}…\n✂ ${formatSize(lost)} was deleted from your context.`;
    });
    return note ? addResultNote(restored, note) : restored;
}

/** Copies `turn` without the pictures whose files were deleted, telling the agent about those that
 *  a tool returned. */
function dropLostPictures(turn: ChatTurn): ChatTurn {
    const isKept = (picture: ImageAttachment) => !isLostPicture(picture.url);
    const parts = turn.parts.map(part => {
        const result = part.kind === 'tool' ? part.call.result : undefined;
        const pictures = result?.pictures?.filter(isKept);
        const lost = (result?.pictures?.length ?? 0) - (pictures?.length ?? 0);
        return part.kind === 'tool' && result && lost > 0
            ? addResultNote({ ...part, call: { ...part.call, result: { ...result, pictures } } },
                `${lost} picture(s) that the tool originally returned were deleted from your context.`)
            : part;
    });
    return { ...turn, parts, ...turn.pictures && { pictures: turn.pictures.filter(isKept) } };
}

function addResultNote(part: TurnPart, note: string): TurnPart {
    const result = part.kind === 'tool' ? part.call.result : undefined;
    const notes = [result?.note, note].filter(Boolean).join(' ');
    return part.kind === 'tool' && result
        ? { ...part, call: { ...part.call, result: { ...result, note: notes } } }
        : part;
}
