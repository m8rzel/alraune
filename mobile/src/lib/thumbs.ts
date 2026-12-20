// Miniaturen der Artefakte (data-URL vom Mac) sparsam laden: ein Cache je Mac, Artefakt und Version,
// laufende Anfragen werden geteilt, höchstens drei gleichzeitig.
import { useEffect, useState } from 'react'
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

/** data-URL der Miniatur oder null (keine bzw. noch nicht geladen). */
export function useArtifactThumb(macId: string | undefined, artifactId: string | undefined, version: number | undefined): string | null {
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const key = macId && artifactId ? `${macId}:${artifactId}:${version ?? 0}` : null
  const [loaded, setLoaded] = useState<{ key: string; uri: string | null } | null>(null)

  useEffect(() => {
    if (!key || !transport || !artifactId || cache.has(key)) return
    let alive = true
    let p = pending.get(key)
    if (!p) {
      p = slot(() => transport.call('hub.artifacts.thumbnail', artifactId, version))
        .then(
          (uri) => {
            // Nur echte Antworten merken; nach einem Netzfehler beim nächsten Anzeigen erneut versuchen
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
  }, [key, transport, artifactId, version])

  if (!key) return null
  if (cache.has(key)) return cache.get(key) ?? null
  return loaded?.key === key ? loaded.uri : null
}
