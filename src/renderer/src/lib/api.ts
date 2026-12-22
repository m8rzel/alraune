// Dünne Schicht über window.leitstand: typisierte Aufrufe, freundliche Fehler, ein zentraler Event-Verteiler.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApiArgs, ApiChannel, ApiResult, PtyDataEvent } from '@shared/ipc'
import type { UiEvent } from '@shared/types'
import type { SimFrameEvent } from '@shared/api/simulator'
import { toast } from './toast'
import { t } from '@shared/i18n'

const bridge = typeof window !== 'undefined' ? window.leitstand : undefined

/** Fehler aus dem Hauptprozess in einen kurzen deutschen Satz übersetzen. */
export function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/No handler registered/i.test(raw)) return t('This feature is not available yet.')
  // Electron hängt "Error invoking remote method 'x': Error: …" davor
  const m = raw.match(/Error invoking remote method '[^']+': (?:\w*Error: )?(.*)$/s)
  return (m ? m[1] : raw).trim() || t('Unknown error')
}

export function isMissingHandler(err: unknown): boolean {
  return /No handler registered/i.test(err instanceof Error ? err.message : String(err))
}

export function invoke<K extends ApiChannel>(channel: K, ...args: ApiArgs<K>): Promise<ApiResult<K>> {
  if (!bridge) return Promise.reject(new Error(t('Bridge to the main process is missing')))
  return bridge.invoke(channel, ...args)
}

/** Aufruf für Aktionen: Fehler werden als Toast gezeigt, Ergebnis ist undefined bei Fehler. */
export async function act<K extends ApiChannel>(channel: K, ...args: ApiArgs<K>): Promise<ApiResult<K> | undefined> {
  try {
    return await invoke(channel, ...args)
  } catch (err) {
    toast.error(friendlyError(err))
    return undefined
  }
}

// ---- Event-Verteiler: genau ein Abo an der Brücke, beliebig viele Hörer ----
type Listener = (e: UiEvent) => void
const listeners = new Set<Listener>()
let unsub: (() => void) | null = null
export function onUiEvent(l: Listener): () => void {
  listeners.add(l)
  if (!unsub && bridge) unsub = bridge.onEvent((e) => listeners.forEach((fn) => fn(e)))
  return () => listeners.delete(l)
}

type PtyListener = (e: PtyDataEvent) => void
const ptyListeners = new Set<PtyListener>()
let ptyUnsub: (() => void) | null = null
export function onPtyData(l: PtyListener): () => void {
  ptyListeners.add(l)
  if (!ptyUnsub && bridge) ptyUnsub = bridge.onPty((e) => ptyListeners.forEach((fn) => fn(e)))
  return () => ptyListeners.delete(l)
}

type SimListener = (e: SimFrameEvent) => void
const simListeners = new Set<SimListener>()
let simUnsub: (() => void) | null = null
/** Live picture of simulators this window watches (sim.watch) */
export function onSimFrame(l: SimListener): () => void {
  simListeners.add(l)
  if (!simUnsub && bridge) simUnsub = bridge.onSim((e) => simListeners.forEach((fn) => fn(e)))
  return () => simListeners.delete(l)
}

export interface ApiState<T> {
  data: T | undefined
  error: string | null
  missing: boolean
  loading: boolean
  reload: () => void
}

/**
 * Lädt Daten über einen Kanal und lädt neu, wenn ein passendes UiEvent kommt.
 * args = null überspringt das Laden.
 */
export function useApi<K extends ApiChannel>(
  channel: K,
  args: ApiArgs<K> | null,
  reloadOn?: (e: UiEvent) => boolean
): ApiState<ApiResult<K>> {
  const [data, setData] = useState<ApiResult<K> | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [loading, setLoading] = useState(args !== null)
  const key = args === null ? null : JSON.stringify(args)
  const seq = useRef(0)
  const filterRef = useRef(reloadOn)
  filterRef.current = reloadOn

  const load = useCallback(() => {
    if (key === null) return
    const my = ++seq.current
    setLoading(true)
    invoke(channel, ...(JSON.parse(key) as ApiArgs<K>))
      .then((res) => {
        if (my !== seq.current) return
        setData(res)
        setError(null)
        setMissing(false)
      })
      .catch((err) => {
        if (my !== seq.current) return
        setError(friendlyError(err))
        setMissing(isMissingHandler(err))
      })
      .finally(() => {
        if (my === seq.current) setLoading(false)
      })
  }, [channel, key])

  useEffect(() => {
    setData(undefined)
    load()
  }, [load])

  useEffect(() => {
    if (key === null) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = onUiEvent((e) => {
      if (!filterRef.current || !filterRef.current(e)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(load, 80)
    })
    return () => {
      off()
      if (timer) clearTimeout(timer)
    }
  }, [key, load])

  return { data, error, missing, loading, reload: load }
}

/** Wie act, aber mit true/false für Aufrufe ohne Rückgabewert. */
export async function run<K extends ApiChannel>(channel: K, ...args: ApiArgs<K>): Promise<boolean> {
  try {
    await invoke(channel, ...args)
    return true
  } catch (err) {
    toast.error(friendlyError(err))
    return false
  }
}

/** Pfad einer gezogenen Datei; leer ohne Pfad (Zwischenablage) oder ohne Brücke. */
export function pathForFile(file: File): string {
  return bridge?.pathForFile?.(file) ?? ''
}
