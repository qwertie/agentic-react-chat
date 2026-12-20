// Translation comes from @holders/core, so that ARC's phrases and the widgets' own phrases go
// through one set of translators (see @holders' docs/translation.md).
export {
    chooseLanguage, choosePlural, fillPlaceholders, getLanguage, makeTranslator, mergeTranslationMaps, setLanguage,
    setTranslators, splitLanguageCode, t, widgetTranslations,
} from '@holders/core';
export type { PhraseValues, Translation, TranslationMap, Translator } from '@holders/core';
