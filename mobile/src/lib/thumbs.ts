// Load thumbnails of artifacts and chat files (data URL from the Mac) sparingly: one cache per Mac, item and version,
// running requests are shared, at most three at the same time.
import { useEffect, useRef, useState } from 'react'
import { errorText, RemoteCallError, type Transport } from '@/api/transport'
import { useRemote } from '@/state/remote'
import { t } from '@/i18n'

const cache = new Map<string, string | null>()
const pending = new Map<string, Promise<Loaded>>()
/** error: why there is no picture; never remembered, so the next attempt asks the Mac again */
interface Loaded {
  uri: string | null
  error?: string
}
const MAX_PARALLEL = 3
let active = 0
const queue: (() => void)[] = []

function slot<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      active += 1
      fn()
        .then(resolve, reject)
        .finally(() => {
          active -= 1
          queue.shift()?.()
        })
    }
    if (active < MAX_PARALLEL) run()
    else queue.push(run)
  })
}

/** Data URL of the thumbnail or null (none, or not loaded yet). */
export function useArtifactThumb(macId: string | undefined, artifactId: string | undefined, version: number | undefined): string | null {
  const key = macId && artifactId ? `${macId}:${artifactId}:${version ?? 0}` : null
  return useThumb(macId, key, (tp) => tp.call('hub.artifacts.thumbnail', artifactId!, version)).uri
}

export interface FileThumb {
  uri: string | null
  /** still on its way (or the Mac is not connected yet) */
  loading: boolean
  /** the Mac's reason; without one there is simply no preview for this file */
  error: string | null
  retry: () => void
}

/** The same for an image or video in the chat; mtime tells versions of the same file apart. */
export function useFileThumb(macId: string, path: string, mtime: number, size: number): FileThumb {
  return useThumb(macId, `${macId}:file:${path}:${mtime}:${size}`, (tp) => tp.call('files.thumbnail', path, size))
}

/** Alraune before 0.1.103 refuses the channel by name: say what helps instead */
const reason = (err: unknown): string =>
  err instanceof RemoteCallError && err.status === 403 && err.message.includes('files.thumbnail') ? t('Alraune on this Mac is too old for this. Update it there, then try again.') : errorText(err)

function useThumb(macId: string | undefined, key: string | null, load: (t: Transport) => Promise<string | null>): FileThumb {
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const [loaded, setLoaded] = useState<(Loaded & { key: string }) | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The key names everything load depends on
  const latest = useRef(load)
  useEffect(() => {
    latest.current = load
  })

  useEffect(() => {
    if (!key || !transport || cache.has(key)) return
    let alive = true
    let p = pending.get(key)
    if (!p) {
      p = slot(() => latest.current(transport))
        .then(
          (uri): Loaded => {
            // Only remember real answers; after a network error try again the next time it is shown
            const ok = typeof uri === 'string' && uri.startsWith('data:image') ? uri : null
            cache.set(key, ok)
            return { uri: ok }
          },
          (err: unknown): Loaded => ({ uri: null, error: reason(err) })
        )
        .finally(() => pending.delete(key))
      pending.set(key, p)
    }
    void p.then((r) => alive && setLoaded({ key, ...r }))
    return () => {
      alive = false
    }
  }, [key, transport, attempt])

  const retry = () => {
    setLoaded(null)
    setAttempt((n) => n + 1)
  }
  if (!key) return { uri: null, loading: false, error: null, retry }
  if (cache.has(key)) return { uri: cache.get(key) ?? null, loading: false, error: null, retry }
  const now = loaded?.key === key ? loaded : null
  return { uri: now?.uri ?? null, loading: !now, error: now?.error ?? null, retry }
}
