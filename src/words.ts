/** A word of a text, normalized for comparing (lowercase, inner punctuation removed), and where
 *  it is in the text. */
export interface IndexedWord {
    norm: string;
    start: number;
    end: number;
}

const WORD_RE = /[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;

/** Splits `text` into words of letters and digits (keeping inner apostrophes, hyphens and
 *  underscores, as in "don't"), so that texts can be compared regardless of punctuation and
 *  Markdown syntax. */
export function extractWords(text: string): IndexedWord[] {
    const out: IndexedWord[] = [];
    for (const match of text.matchAll(WORD_RE)) {
        const norm = match[0].toLowerCase().replace(NON_WORD_RE, '');
        if (norm.length > 0) {
            out.push({ norm, start: match.index, end: match.index + match[0].length });
        }
    }
    return out;
}
