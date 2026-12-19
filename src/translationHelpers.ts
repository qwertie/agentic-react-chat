// Layer 2 of translation: helpers that are useful with any translation system.
import type { PhraseValues } from './translation.js';

/** Replaces `{name}` placeholders with String(values[name]), leaving names missing from `values`
 *  as written. A name is missing unless `name in values`, so a value that is present but undefined
 *  shows as 'undefined'. */
export function fillPlaceholders(text: string, values?: PhraseValues): string {
    return values ? text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
        name in values ? String(values[name]) : placeholder) : text;
}

const pluralRulesCache = new Map<string, Intl.PluralRules>();

/** Picks the form for `count` by the language's plural rules (Intl.PluralRules, cached per
 *  language); `other` is required, and is picked when the form for `count` is missing. */
export function choosePlural(language: string, count: number,
                             forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }): string {
    let rules = pluralRulesCache.get(language);
    if (!rules) {
        rules = new Intl.PluralRules(language);
        pluralRulesCache.set(language, rules);
    }
    return forms[rules.select(count)] ?? forms.other;
}

/** Picks the first of the user's languages (BCP 47 tags, best first) that `available` has;
 *  'de-AT' matches 'de'. Tags are compared ignoring case, and the result is spelled as in
 *  `available`. */
export function chooseLanguage(preferred: readonly string[], available: readonly string[]): string | undefined {
    const lowerAvailable = available.map(language => language.toLowerCase());
    for (const language of preferred) {
        for (const candidate of splitLanguageCode(language.toLowerCase())) {
            const index = lowerAvailable.indexOf(candidate);
            if (index >= 0)
                return available[index];
        }
    }
    return undefined;
}

/** Gets a language code and, if it has subtags, its base language: ['de-AT', 'de'], or ['de']. */
export function splitLanguageCode(language: string): string[] {
    const base = language.split('-')[0];
    return base === language ? [language] : [language, base];
}
