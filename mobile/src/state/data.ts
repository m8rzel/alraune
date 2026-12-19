// Daten von einem oder mehreren Macs laden und bei passenden Events neu laden.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Transport } from '@/api/transport'
import { errorText } from '@/api/transport'
import { useRemote, type MacConn, type MacEvent } from './remote'

export interface MacResult<T> {
  conn: MacConn
  data: T | undefined
  error: string | null
}

/**
 * Lädt `load` für jeden der angegebenen Macs (oder alle) und lädt neu, wenn `invalidate` für ein Event dieses Macs
 * true liefert (oder bei reset). `key` ersetzt die Abhängigkeitsliste: ändert er sich, wird neu geladen.
 */
export function useMacsData<T>(
  key: string,
  load: (t: Transport, conn: MacConn) => Promise<T>,
  invalidate: (e: MacEvent) => boolean,
  macIds?: string[]
) {
  const { conns, subscribe } = useRemote()
  const targets = macIds ? conns.filter((c) => macIds.includes(c.mac.id)) : conns
  const targetKey = targets.map((c) => c.mac.id).join('|')
  const [results, setResults] = useState<Record<string, { data: T | undefined; error: string | null }>>({})
  const [loading, setLoading] = useState(true)
  const loadRef = useRef(load)
  const invRef = useRef(invalidate)
  const targetsRef = useRef(targets)
  // Neueste Funktionen/Ziele für Callbacks und Abos merken (nach dem Rendern, nicht währenddessen)
  useEffect(() => {
    loadRef.current = load
    invRef.current = invalidate
    targetsRef.current = targets
  })

  const loadOne = useCallback(async (c: MacConn) => {
    try {
      const data = await loadRef.current(c.transport, c)
      setResults((prev) => ({ ...prev, [c.mac.id]: { data, error: null } }))
    } catch (err) {
      setResults((prev) => ({ ...prev, [c.mac.id]: { data: prev[c.mac.id]?.data, error: errorText(err) } }))
    }
  }, [])

  const reload = useCallback(async () => {
    await Promise.all(targetsRef.current.map(loadOne))
    setLoading(false)
  }, [loadOne])

  useEffect(() => {
    setLoading(true)
    void reload()
  }, [key, targetKey, reload])

  // Events bündeln: mehrere Hinweise kurz hintereinander lösen nur ein Neuladen aus
  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const unsub = subscribe((macId, e) => {
      const c = targetsRef.current.find((x) => x.mac.id === macId)
      if (!c) return
      if (e.type !== 'reset' && !invRef.current(e)) return
      clearTimeout(timers.get(macId))
      timers.set(
        macId,
        setTimeout(() => void loadOne(c), 250)
      )
    })
    return () => {
      unsub()
      timers.forEach((t) => clearTimeout(t))
    }
  }, [subscribe, loadOne])

  const list: MacResult<T>[] = targets.map((conn) => ({ conn, data: results[conn.mac.id]?.data, error: results[conn.mac.id]?.error ?? null }))
  return { results: list, loading, reload }
}

/** Ein Mac, ein Ergebnis. */
export function useMacData<T>(macId: string | undefined, key: string, load: (t: Transport) => Promise<T>, invalidate: (e: MacEvent) => boolean) {
  const { results, loading, reload } = useMacsData(`${macId}:${key}`, (t) => load(t), invalidate, macId ? [macId] : [])
  const r = results[0]
  return { data: r?.data, error: r?.error ?? null, loading, reload, conn: r?.conn }
}

/** Live-Events eines Macs direkt abonnieren (z. B. message.delta zum Anhängen). */
export function useMacEvents(macId: string | undefined, fn: (e: MacEvent) => void) {
  const { subscribe } = useRemote()
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => subscribe((id, e) => id === macId && ref.current(e)), [subscribe, macId])
}
