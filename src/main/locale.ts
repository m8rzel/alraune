// Language of the app in the main process. The UI keeps the choice (Settings → General) and pushes it here
// via ui.setLocale; it is stored as a setting so menus, notifications and agent prompts use it from the start.
import { getLocale, isLocale, onLocaleChange, setLocale, type Locale } from '@shared/i18n'
import { getRepo } from './context'

const KEY = 'locale'

export function loadLocale(): Locale {
  try {
    return setLocale(getRepo().getSetting<unknown>(KEY, null))
  } catch {
    return getLocale()
  }
}

export function saveLocale(locale: unknown): Locale {
  const next = setLocale(isLocale(locale) ? locale : null)
  try {
    getRepo().setSetting(KEY, next)
  } catch {
    /* without a database (tests) the language only lives in memory */
  }
  return next
}

export { onLocaleChange }
