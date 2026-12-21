// Language of the UI: kept in localStorage so it is known synchronously at startup, pushed to the main process
// (menus, notifications, agent prompts). Changing it reloads the window so every text is rendered anew.
import { DEFAULT_LOCALE, getLocale, setLocale, type Locale } from '@shared/i18n'
import { invoke } from './api'
import { getPref, setPref } from './prefs'

const KEY = 'language'

export function initLocale(): Locale {
  const locale = setLocale(getPref<string>(KEY, DEFAULT_LOCALE))
  document.documentElement.lang = locale
  invoke('ui.setLocale', locale).catch(() => {})
  return locale
}

export function changeLocale(locale: Locale): void {
  if (locale === getLocale()) return
  setPref(KEY, locale)
  invoke('ui.setLocale', locale)
    .catch(() => {})
    .finally(() => window.location.reload())
}
