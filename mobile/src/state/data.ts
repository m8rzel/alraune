// Load data from one or more Macs and reload on matching events.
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
 * Loads `load` for each of the given Macs (or all) and reloads when `invalidate` returns true for an event of this Mac
 * (or on reset). A number means: reload after that many ms, however many events come until then. `key` replaces the dependency list: if it changes, it reloads.
 */
export function useMacsData<T>(
  key: string,
  load: (t: Transport, conn: MacConn) => Promise<T>,
  invalidate: (e: MacEvent) => boolean | number,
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
  // Remember the latest functions/targets for callbacks and subscriptions (after rendering, not during it)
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

  // Batch events: several hints in quick succession trigger only one reload
  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const unsub = subscribe((macId, e) => {
      const c = targetsRef.current.find((x) => x.mac.id === macId)
      if (!c) return
      const hit = e.type === 'reset' || invRef.current(e)
      if (hit === false) return
      if (typeof hit === 'number' && timers.has(macId)) return
      clearTimeout(timers.get(macId))
      timers.set(
        macId,
        setTimeout(() => {
          timers.delete(macId)
          void loadOne(c)
        }, typeof hit === 'number' ? hit : 250)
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

/** One Mac, one result. */
export function useMacData<T>(macId: string | undefined, key: string, load: (t: Transport) => Promise<T>, invalidate: (e: MacEvent) => boolean) {
  const { results, loading, reload } = useMacsData(`${macId}:${key}`, (t) => load(t), invalidate, macId ? [macId] : [])
  const r = results[0]
  return { data: r?.data, error: r?.error ?? null, loading, reload, conn: r?.conn }
}

/** Subscribe to a Mac's live events directly (e.g. message.delta for appending). */
export function useMacEvents(macId: string | undefined, fn: (e: MacEvent) => void) {
  const { subscribe } = useRemote()
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => subscribe((id, e) => id === macId && ref.current(e)), [subscribe, macId])
}
