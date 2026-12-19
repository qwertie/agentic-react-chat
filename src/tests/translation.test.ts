import { afterEach, describe, expect, test } from 'vitest';

import { getLanguage, setLanguage, setTranslators, t, type Translator } from '../translation.js';
import { chooseLanguage, choosePlural, fillPlaceholders, splitLanguageCode } from '../translationHelpers.js';
import { makeTranslator, mergeTranslationMaps, type TranslationMap } from '../translationMaps.js';

const defaultLanguage = getLanguage();

describe('t', () => {
    afterEach(() => setTranslators());

    test('with no translators, t gives the untranslated text with its placeholders filled', () => {
        expect(t('Hello, {name}!', { name: 'Ann' })).toBe('Hello, Ann!');
        expect(t('Cancel')).toBe('Cancel');
    });

    test('skips undefined and unchanged answers (raw, filled, or the key); the first real answer wins', () => {
        const asked: string[] = [];
        const answer = (text: string | undefined): Translator => () => {
            asked.push(String(text));
            return text;
        };
        setTranslators(answer(undefined), answer('Hi, {name}'), answer('Hi, Ann'), answer('greeting'),
                       answer('Hallo, Ann'), answer('never asked'));
        expect(t('Hi, {name}', { name: 'Ann' }, 'greeting')).toBe('Hallo, Ann');
        expect(asked).toEqual(['undefined', 'Hi, {name}', 'Hi, Ann', 'greeting', 'Hallo, Ann']);
    });

    test('key-only callers (untranslated is \'\') get the key back when nothing translates', () => {
        setTranslators(() => '', (_, __, key) => key);
        expect(t('', undefined, 'menu.open')).toBe('menu.open');
        expect(t('')).toBe('');
        setTranslators((_, __, key) => key === 'menu.open' ? 'Öffnen' : undefined);
        expect(t('', undefined, 'menu.open')).toBe('Öffnen');
    });

    test('does not fill placeholders in an answer', () => {
        setTranslators(() => 'Hallo, {name}');
        expect(t('Hi, {name}', { name: 'Ann' })).toBe('Hallo, {name}');
    });
});

describe('getLanguage', () => {
    afterEach(() => setLanguage(defaultLanguage));

    test('is Intl\'s default language (the browser\'s or OS\'s), then whatever setLanguage set', () => {
        expect(getLanguage()).toBe(Intl.DateTimeFormat().resolvedOptions().locale);
        setLanguage('de-AT');
        expect(getLanguage()).toBe('de-AT');
    });
});

describe('makeTranslator', () => {
    const map: TranslationMap = {
        'Cancel': { de: 'Abbrechen', fr: 'Annuler' },
        'Hi, {name}': { de: 'Hallo, {name}' },
        'Also stop {n} running subagent(s)?': {
            en: ({ n }) => n === 1 ? 'Also stop the running subagent?' : 'Also stop the {n} running subagents?',
            de: ({ n }) => n === 1 ? 'Auch den laufenden Subagenten stoppen?' : 'Auch die {n} Subagenten stoppen?',
        },
        'stop.title': { de: 'Stoppen (per Schlüssel)' },
        'Stop': { de: 'Stoppen', 'de-AT': 'Anhalten' },
    };

    test('translates by string, filling placeholders', () => {
        expect(makeTranslator(map, 'de')('Hi, {name}', { name: 'Ann' }, undefined)).toBe('Hallo, Ann');
        expect(makeTranslator(map, 'fr')('Cancel', undefined, undefined)).toBe('Annuler');
    });

    test('fills placeholders in the result of a function translation; an `en` entry is honored', () => {
        const phrase = 'Also stop {n} running subagent(s)?';
        expect(makeTranslator(map, 'de')(phrase, { n: 3 }, undefined)).toBe('Auch die 3 Subagenten stoppen?');
        expect(makeTranslator(map, 'en')(phrase, { n: 1 }, undefined)).toBe('Also stop the running subagent?');
        expect(makeTranslator(map, 'en-US')(phrase, { n: 2 }, undefined)).toBe('Also stop the 2 running subagents?');
    });

    test('looks up the key before the untranslated text', () => {
        expect(makeTranslator(map, 'de')('Stop', undefined, 'stop.title')).toBe('Stoppen (per Schlüssel)');
        expect(makeTranslator(map, 'de')('Stop', undefined, 'unknown.key')).toBe('Stoppen');
    });

    test('falls back to the base language: de-AT, then de', () => {
        expect(makeTranslator(map, 'de-AT')('Stop', undefined, undefined)).toBe('Anhalten');
        expect(makeTranslator(map, 'de-AT')('Cancel', undefined, undefined)).toBe('Abbrechen');
    });

    test('gives undefined if the map lacks the phrase or the language', () => {
        expect(makeTranslator(map, 'de')('Missing', undefined, undefined)).toBeUndefined();
        expect(makeTranslator(map, 'ja')('Cancel', undefined, undefined)).toBeUndefined();
    });

    test('Regression_2026_12_18: inherited object members are not translations', () => {
        expect(makeTranslator(map, 'de')('Stop', undefined, 'constructor')).toBe('Stoppen');
        expect(makeTranslator(map, 'toString')('Cancel', undefined, undefined)).toBeUndefined();
        expect(makeTranslator(map, '__proto__')('Cancel', undefined, undefined)).toBeUndefined();
        const inherited: TranslationMap = Object.create({ Missing: { de: 'Geerbt' } });
        expect(makeTranslator(inherited, 'de')('Missing', undefined, undefined)).toBeUndefined();
    });

    test('without a language, follows the current language on each call', () => {
        const translate = makeTranslator(map);
        try {
            setLanguage('en');
            expect(translate('Cancel', undefined, undefined)).toBeUndefined();
            setLanguage('de-AT');
            expect(translate('Stop', undefined, undefined)).toBe('Anhalten');
            setLanguage('fr');
            expect(translate('Cancel', undefined, undefined)).toBe('Annuler');
        } finally {
            setLanguage(defaultLanguage);
        }
    });

    test('works as a translator of t, before a system that falls back to English', () => {
        try {
            setTranslators(makeTranslator(map, 'ja'), (untranslated, values) => fillPlaceholders(untranslated, values),
                           makeTranslator(map, 'de'));
            expect(t('Cancel')).toBe('Abbrechen');
        } finally {
            setTranslators();
        }
    });
});

describe('mergeTranslationMaps', () => {
    test('Regression_2026_12_19: preserves phrases named __proto__ when merging', () => {
        const merged = mergeTranslationMaps([
            { ['__proto__']: { de: 'Prototyp', fr: 'Prototype' } },
            { ['__proto__']: { de: 'Objektprototyp' } },
        ]);
        expect(Object.keys(merged)).toEqual(['__proto__']);
        expect(makeTranslator(merged, 'de')('__proto__', undefined, undefined)).toBe('Objektprototyp');
        expect(makeTranslator(merged, 'fr')('__proto__', undefined, undefined)).toBe('Prototype');
    });

    test('merges phrase by phrase and language by language; later maps win', () => {
        const merged = mergeTranslationMaps([
            { Cancel: { de: 'Abbrechen', fr: 'Annuler' }, OK: { de: 'OK' } },
            { Cancel: { de: 'Abbruch', es: 'Cancelar' }, Yes: { de: 'Ja' } },
        ]);
        expect(merged).toEqual({
            Cancel: { de: 'Abbruch', fr: 'Annuler', es: 'Cancelar' }, OK: { de: 'OK' }, Yes: { de: 'Ja' },
        });
    });
});

describe('translation helpers', () => {
    test('fillPlaceholders shows values with String(), and leaves missing names as written', () => {
        expect(fillPlaceholders('{a}, {b}, {c}, {d}', { a: null, b: 7, c: undefined })).toBe('null, 7, undefined, {d}');
        expect(fillPlaceholders('{a}')).toBe('{a}');
    });

    test('choosePlural picks the form by the language\'s plural rules, or `other`', () => {
        const forms = { one: 'файл', few: 'файла', many: 'файлов', other: 'файла (дробь)' };
        expect([1, 3, 5, 21, 1.5].map(n => choosePlural('ru', n, forms)))
            .toEqual(['файл', 'файла', 'файлов', 'файл', 'файла (дробь)']);
        expect(choosePlural('fr', 0, { one: 'fichier', other: 'fichiers' })).toBe('fichier');
        expect(choosePlural('en', 0, { one: 'file', other: 'files' })).toBe('files');
        expect(choosePlural('ru', 5, { one: 'файл', other: 'файлы' })).toBe('файлы');
    });

    test('chooseLanguage picks the first preferred language available, matching a base language', () => {
        expect(chooseLanguage(['de-AT', 'fr'], ['en', 'fr', 'de'])).toBe('de');
        expect(chooseLanguage(['pt-BR', 'es'], ['pt-br', 'pt', 'es'])).toBe('pt-br');
        expect(chooseLanguage(['it', 'es-MX'], ['en', 'es'])).toBe('es');
        expect(chooseLanguage(['it'], ['en', 'es'])).toBeUndefined();
    });

    test('splitLanguageCode gives a language code and, if it has subtags, its base language', () => {
        expect(splitLanguageCode('de-AT')).toEqual(['de-AT', 'de']);
        expect(splitLanguageCode('de')).toEqual(['de']);
    });
});
