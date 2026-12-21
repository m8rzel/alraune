// App-Einstellungen (Sprache, Darstellung, Face ID, Demo-Modus, Name, Mitteilungen), gespeichert im SecureStore.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DEFAULT_LOCALE, setLocale, type Locale } from '@/i18n'
import { readJson, writeJson } from '@/lib/storage'

export type Appearance = 'system' | 'light' | 'dark'

export interface Settings {
  appearance: Appearance
  /** Face ID vor Stoppen, Starten und Entscheiden. */
  faceId: boolean
  /** Beispieldaten statt echter Macs. Standard, solange kein Mac eingetragen ist. */
  demoMode: boolean
  /** Für die Begrüßung auf der Startseite; leer = ohne Namen. */
  userName: string
  /** Lokale Mitteilung bei neuer offener Entscheidung. */
  notifyDecisions: boolean
  /** Lokale Mitteilung, wenn ein Thread fertig ist, fehlschlägt oder dich braucht. */
  notifyThreads: boolean
  /** UI language; English by default. */
  language: Locale
}

const KEY = 'alraune.settings'
const DEFAULTS: Settings = { appearance: 'system', faceId: true, demoMode: true, userName: '', notifyDecisions: true, notifyThreads: true, language: DEFAULT_LOCALE }

interface SettingsCtx {
  settings: Settings
  loaded: boolean
  update: (patch: Partial<Settings>) => void
}

const Ctx = createContext<SettingsCtx>({ settings: DEFAULTS, loaded: false, update: () => {} })

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    void readJson<Settings>(KEY, DEFAULTS).then((s) => {
      setSettings({ ...s, language: setLocale(s.language) })
      setLoaded(true)
    })
  }, [])

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      if (patch.language !== undefined) next.language = setLocale(patch.language)
      void writeJson(KEY, next)
      return next
    })
  }, [])

  const value = useMemo(() => ({ settings, loaded, update }), [settings, loaded, update])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useSettings = () => useContext(Ctx)
