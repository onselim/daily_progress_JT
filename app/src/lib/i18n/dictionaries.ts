import { DEFAULT_LANGUAGE, isLanguageCode, parseLanguageList, type LanguageCode } from './languages';
import { en, type TranslationKey } from './translations/en';

export type Dictionary = Record<TranslationKey, string>;

export const STORAGE_KEY = 'app_language';

/** English is always there (it is the fallback); the others are downloaded when somebody uses them. */
const loaded: Partial<Record<LanguageCode, Dictionary>> = { en };

const LOADERS: Record<Exclude<LanguageCode, 'en'>, () => Promise<Dictionary>> = {
  tr: () => import('./translations/tr').then((m) => m.tr),
  ar: () => import('./translations/ar').then((m) => m.ar),
  ru: () => import('./translations/ru').then((m) => m.ru),
  ka: () => import('./translations/ka').then((m) => m.ka),
  fr: () => import('./translations/fr').then((m) => m.fr),
  de: () => import('./translations/de').then((m) => m.de),
  es: () => import('./translations/es').then((m) => m.es),
  ku: () => import('./translations/ku').then((m) => m.ku),
};

export function dictionary(code: LanguageCode): Dictionary {
  return loaded[code] ?? en;
}

/** Never fails: a language that cannot be downloaded shows English texts. */
export async function loadLanguages(codes: LanguageCode[]): Promise<void> {
  await Promise.all(
    codes.map(async (code) => {
      if (code === 'en' || loaded[code]) return;
      try {
        loaded[code] = await LOADERS[code]();
      } catch (err) {
        console.warn(`language ${code} not loaded`, err);
      }
    }),
  );
}

function readStoredLanguage(): LanguageCode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isLanguageCode(stored) ? stored : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

/** Languages the first screen needs, the main one first. A print URL's `?lang=` or `?langs=` (several, for a report in more
 * than one language) wins over the stored choice: the nightly PDF is made in a fresh browser without one. */
export function startLanguages(params: URLSearchParams): LanguageCode[] {
  const multi = parseLanguageList(params.get('langs'));
  const single = params.get('lang');
  if (isLanguageCode(single)) return [single, ...multi];
  return multi.length > 0 ? multi : [readStoredLanguage()];
}
