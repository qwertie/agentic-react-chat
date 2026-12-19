// Layer 1 of translation: `t` and the translators it asks, which work with any translation
// system. translationHelpers.ts has helpers for any system; translationMaps.ts has holders' own.
import { fillPlaceholders } from './translationHelpers.js';

/** Values for a phrase's `{name}` placeholders, each shown with String(value), so null shows as
 *  'null'. */
export type PhraseValues = Record<string, unknown>;

/** Translates a phrase into finished text. Returning undefined, or the untranslated text (or the
 *  key), lets the next translator try, so a system that falls back to English or to the key fits
 *  as is. `untranslated` is '' for systems that look phrases up only by key; such callers must pass
 *  a key. */
export type Translator = (untranslated: string | '', values: PhraseValues | undefined, key: string | undefined)
    => string | undefined;

let translators: readonly Translator[] = [];
let language = Intl.DateTimeFormat().resolvedOptions().locale;

/** Gets a phrase in the user's language from the translators, in order. A translator's answer is
 *  skipped if it is undefined, or equals the untranslated text (raw or with its placeholders
 *  filled), or equals `key`; the first answer not skipped is returned as is. If every answer is
 *  skipped, `t` returns the untranslated text with its placeholders filled, or if `untranslated`
 *  is '', the key (or ''). The skipping lets a system that falls back to English sit anywhere in
 *  the chain. */
export function t(untranslated: string | '', values?: PhraseValues, key?: string): string {
    const filled = fillPlaceholders(untranslated, values);
    for (const translator of translators) {
        const answer = translator(untranslated, values, key);
        if (answer !== undefined && answer !== untranslated && answer !== filled && answer !== key)
            return answer;
    }
    return untranslated === '' ? key ?? '' : filled;
}

/** Sets the translators that `t` asks, in order; with none (the default), `t` gives the
 *  untranslated text. Widgets that have rendered keep their text until they re-render. */
export function setTranslators(...next: Translator[]): void {
    translators = next;
}

/** Gets the user's language, a BCP 47 code such as 'de-AT'. Until `setLanguage` is called, it is
 *  the default language of `Intl`: the browser's, or outside a browser, the OS's or device's. It
 *  is not the locale of numbers, which stays the browser's. */
export function getLanguage(): string {
    return language;
}

/** Sets the user's language, which `getLanguage` gives. `makeTranslator` returns a translator that
 *  uses the current language if it is not given a `language` argument; other code can use it to
 *  adapt in other ways, e.g. an LLM's system prompt. Like `setTranslators`, it re-renders nothing. */
export function setLanguage(next: string): void {
    language = next;
}
