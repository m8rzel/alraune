// Load thumbnails of artifacts and chat files (data URL from the Mac) sparingly: one cache per Mac, item and version,
// running requests are shared, at most three at the same time.
import { useEffect, useRef, useState } from 'react'
import type { Transport } from '@/api/transport'
import { useRemote } from '@/state/remote'

const cache = new Map<string, string | null>()
const pending = new Map<string, Promise<string | null>>()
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
  return useThumb(macId, key, (tp) => tp.call('hub.artifacts.thumbnail', artifactId!, version))
}

/** The same for an image or video in the chat; mtime tells versions of the same file apart. */
export function useFileThumb(macId: string, path: string, mtime: number, size: number): string | null {
  return useThumb(macId, `${macId}:file:${path}:${mtime}:${size}`, (tp) => tp.call('files.thumbnail', path, size))
}

function useThumb(macId: string | undefined, key: string | null, load: (t: Transport) => Promise<string | null>): string | null {
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const [loaded, setLoaded] = useState<{ key: string; uri: string | null } | null>(null)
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
          (uri) => {
            // Only remember real answers; after a network error try again the next time it is shown
            const ok = typeof uri === 'string' && uri.startsWith('data:image') ? uri : null
            cache.set(key, ok)
            return ok
          },
          () => null
        )
        .finally(() => pending.delete(key))
      pending.set(key, p)
    }
    void p.then((uri) => alive && setLoaded({ key, uri }))
    return () => {
      alive = false
    }
  }, [key, transport])

  if (!key) return null
  if (cache.has(key)) return cache.get(key) ?? null
  return loaded?.key === key ? loaded.uri : null
}
