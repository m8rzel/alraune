// Copy of src/shared/i18n/index.ts (Metro does not resolve paths outside mobile/). Same API; the German catalog is
// ./de.ts. The language comes from Settings (state/settings.tsx), which calls setLocale().
// Translations for the UI. English is the source language and the default: every user-facing string in the code is
// written in English and wrapped in t(). Other languages map the English source text to their translation
// (see ./de.ts). Missing translations fall back to English, so nothing ever shows up empty.
//
// Rules:
// - Never call t() at module level (constants, top-level arrays): the locale is set at startup, after imports run.
//   Keep the English text in the constant and call t() where it is shown.
// - Placeholders use {name}: t('Delete {name}?', { name }).
// - Counted text uses tn(): tn(n, '{count} thread', '{count} threads').
// - Same English text that needs different translations: pass a context, t('Open', undefined, 'state').
import de from './de'
import { DEVICE_TEXT } from './device'

export type Locale = 'en' | 'de'

/** Languages offered in Settings, in this order. Labels are always in their own language. */
export const LOCALES: { id: Locale; label: string; english: string }[] = [
  { id: 'en', label: 'English', english: 'English' },
  { id: 'de', label: 'Deutsch', english: 'German' }
]

export const DEFAULT_LOCALE: Locale = 'en'

const CATALOGS: Record<Locale, Record<string, string> | null> = { en: null, de }

let current: Locale = DEFAULT_LOCALE
const listeners = new Set<(l: Locale) => void>()

export function isLocale(x: unknown): x is Locale {
  return typeof x === 'string' && LOCALES.some((l) => l.id === x)
}

/** Language for the first start: German on a German phone, otherwise English. */
export function deviceLocale(): Locale {
  try {
    const id = Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 2).toLowerCase()
    return isLocale(id) ? id : DEFAULT_LOCALE
  } catch {
    return DEFAULT_LOCALE
  }
}

export function getLocale(): Locale {
  return current
}

export function setLocale(locale: unknown): Locale {
  const next = isLocale(locale) ? locale : DEFAULT_LOCALE
  if (next !== current) {
    current = next
    listeners.forEach((fn) => fn(next))
  }
  return current
}

export function onLocaleChange(fn: (l: Locale) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** BCP 47 tag for Intl and toLocale*String, e.g. 'de-DE'. */
export function localeTag(locale: Locale = current): string {
  return locale === 'de' ? 'de-DE' : 'en-US'
}

/** English name of a language, for instructions to agents ("Write in German."). */
export function languageName(locale: Locale = current): string {
  return LOCALES.find((l) => l.id === locale)?.english ?? 'English'
}

/** Context separator, as in gettext. */
const CTX = '\u0004'

function fill(text: string, vars?: Record<string, string | number | null | undefined>): string {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m))
}

/** Translates English source text into the current language. */
export function t(source: string, vars?: Record<string, string | number | null | undefined>, context?: string): string {
  const dict = CATALOGS[current]
  // Not in the desktop module: on Android, texts that name the iPhone or iOS have their own wording
  const own = context === undefined ? DEVICE_TEXT?.[current][source] : undefined
  const text = own || (dict && ((context !== undefined && dict[context + CTX + source]) || dict[source])) || source
  return fill(text, vars)
}

/** Counted text: picks singular or plural and fills {count}. */
export function tn(count: number, one: string, other: string, vars?: Record<string, string | number | null | undefined>, context?: string): string {
  return t(count === 1 ? one : other, { count, ...vars }, context)
}

/** Translation for a given locale without switching (e.g. for tests or a preview). */
export function tFor(locale: Locale, source: string, vars?: Record<string, string | number | null | undefined>, context?: string): string {
  const prev = current
  current = locale
  try {
    return t(source, vars, context)
  } finally {
    current = prev
  }
}

/** Key in a catalog for text with a context. */
export function ctxKey(context: string, source: string): string {
  return context + CTX + source
}

/**
 * Line for agent prompts: agents get their instructions in English and write everything the user reads in the
 * language of the app. Call it when the prompt is built (not at module level).
 */
export function userLanguageRule(locale: Locale = current): string {
  return `Write everything the user reads (replies, titles, checklists, cards, summaries) in ${languageName(locale)}, unless the user writes to you in another language.`
}
