// Darstellung Hell/Dunkel/System: Klasse .dark an <html>, nativeTheme im Hauptprozess folgt.
import { useEffect, useState } from 'react'
import type { ThemeSource } from '@shared/api/ui'
import { invoke } from './api'
import { getPref, PREF, setPref, usePref } from './prefs'

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null

function apply(source: ThemeSource): void {
  const dark = source === 'dark' || (source === 'system' && !!media?.matches)
  document.documentElement.classList.toggle('dark', dark)
}

/** Einmal beim Start: gespeicherte Wahl anwenden und Systemwechsel verfolgen. */
export function initTheme(): void {
  const source = getPref<ThemeSource>(PREF.theme, 'system')
  apply(source)
  invoke('ui.setThemeSource', source)
    .then(() => apply(getPref<ThemeSource>(PREF.theme, 'system')))
    .catch(() => {})
  media?.addEventListener('change', () => apply(getPref<ThemeSource>(PREF.theme, 'system')))
}

export function setTheme(source: ThemeSource): void {
  setPref(PREF.theme, source)
  apply(source)
  invoke('ui.setThemeSource', source)
    .then(() => apply(source))
    .catch(() => {})
}

export function useTheme(): [ThemeSource, (s: ThemeSource) => void] {
  const [source] = usePref<ThemeSource>(PREF.theme, 'system')
  return [source, setTheme]
}

/** true, wenn gerade dunkel dargestellt wird. */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])
  return dark
}
