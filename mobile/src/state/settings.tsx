// App settings (language, appearance, Face ID, demo mode, name, notifications), stored in SecureStore.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { deviceLocale, setLocale, type Locale } from '@/i18n'
import { readJson, writeJson } from '@/lib/storage'

export type Appearance = 'system' | 'light' | 'dark'

export interface Settings {
  appearance: Appearance
  /** Face ID before stop, start and decide. */
  faceId: boolean
  /** Sample data instead of real Macs. The default as long as no Mac is registered. */
  demoMode: boolean
  /** For the greeting on the home page; empty = without a name. */
  userName: string
  /** Local notification on a new open decision. */
  notifyDecisions: boolean
  /** Local notification when a thread is done, fails or needs you. */
  notifyThreads: boolean
  /** UI language; that of the phone until another one is chosen. */
  language: Locale
}

const KEY = 'alraune.settings'
// setLocale right here: the first texts (sample data too) are made before the stored settings are read
const DEFAULTS: Settings = { appearance: 'system', faceId: true, demoMode: true, userName: '', notifyDecisions: true, notifyThreads: true, language: setLocale(deviceLocale()) }

interface SettingsCtx {
  settings: Settings
  loaded: boolean
  update: (patch: Partial<Settings>) => void
}

const Ctx = createContext<SettingsCtx>({ settings: DEFAULTS, loaded: false, update: () => {} })

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS)
  const [loaded, setLoaded] = useState(false)
  /** Stored only once chosen; until then the app follows the phone. */
  const language = useRef<Locale | undefined>(undefined)

  useEffect(() => {
    void readJson<Partial<Settings>>(KEY, {}).then((s) => {
      language.current = s.language
      setSettings({ ...DEFAULTS, ...s, language: setLocale(s.language ?? DEFAULTS.language) })
      setLoaded(true)
    })
  }, [])

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      if (patch.language !== undefined) next.language = language.current = setLocale(patch.language)
      void writeJson(KEY, { ...next, language: language.current })
      return next
    })
  }, [])

  const value = useMemo(() => ({ settings, loaded, update }), [settings, loaded, update])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useSettings = () => useContext(Ctx)
