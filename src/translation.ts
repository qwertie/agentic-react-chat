// Translation comes from @loyc/hydra, so that ARC's phrases and the widgets' own phrases go
// through one set of translators (see Hydra's docs/translation.md).
export {
    chooseLanguage, choosePlural, fillPlaceholders, getLanguage, makeTranslator, mergeTranslationMaps, setLanguage,
    setTranslators, splitLanguageCode, t, widgetTranslations,
} from '@loyc/hydra';
export type { PhraseValues, Translation, TranslationMap, Translator } from '@loyc/hydra';
