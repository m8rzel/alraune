// Verbindungen zu den Macs: gespeicherte Macs (SecureStore) oder Demo-Macs, je Mac ein Transport und eine
// Long-Poll-Schleife (nur im Vordergrund). Events gehen an Abonnenten, die daraufhin ihre Daten neu laden.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import type { Hello, RemoteEvent } from '@/api/contract'
import { DEMO_MACS, DemoTransport } from '@/api/demo'
import { transportForAddress } from '@/api/select'
import { ABORTED, errorText, type Transport, type TransportKind } from '@/api/transport'
import { useLocalNotifications } from '@/lib/notifications'
import { readList, writeJson } from '@/lib/storage'
import { useSettings } from './settings'

export interface SavedMac {
  id: string
  /** Tailscale-IP oder MagicDNS-Name, optional mit :Port. */
  address: string
  /** Gerätename aus /leitstand/hello. */
  name: string
}

export type ConnState = 'connecting' | 'online' | 'offline'

export interface MacConn {
  mac: SavedMac
  transport: Transport
  state: ConnState
  error: string | null
  /** Dauer der ersten Antwort in ms (Anzeige „direkt, 18 ms“). */
  latencyMs: number | null
  via: TransportKind
}

/** Event eines Macs; `reset` heißt: alles neu laden (Mac neu gestartet, Puffer übergelaufen, Verbindung zurück). */
export type MacEvent = RemoteEvent | { type: 'reset' }
type Listener = (macId: string, e: MacEvent) => void

interface RemoteCtx {
  demo: boolean
  conns: MacConn[]
  savedMacs: SavedMac[]
  loaded: boolean
  conn: (macId: string | undefined) => MacConn | undefined
  /** Mac per Adresse prüfen (/hello) und speichern. */
  addMac: (address: string) => Promise<SavedMac>
  removeMac: (id: string) => void
  subscribe: (fn: Listener) => () => void
}

const KEY = 'alraune.macs'
const Ctx = createContext<RemoteCtx | null>(null)

const macIdFor = (address: string) => `mac-${address.trim().toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    })
  })
}

export function RemoteProvider({ children }: { children: ReactNode }) {
  const { settings, loaded: settingsLoaded, update } = useSettings()
  const [savedMacs, setSavedMacs] = useState<SavedMac[]>([])
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<Record<string, Pick<MacConn, 'state' | 'error' | 'latencyMs' | 'via'>>>({})
  const listeners = useRef(new Set<Listener>())
  const [active, setActive] = useState(AppState.currentState === 'active')

  useEffect(() => {
    void readList<SavedMac>(KEY).then((list) => {
      setSavedMacs(list)
      setLoaded(true)
    })
  }, [])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'))
    return () => sub.remove()
  }, [])

  // Demo, solange eingeschaltet – Standard, solange kein Mac eingetragen ist
  const demo = settings.demoMode || (loaded && savedMacs.length === 0)

  const transports = useMemo(() => {
    const list: { mac: SavedMac; transport: Transport }[] = demo
      ? DEMO_MACS.map((m) => ({ mac: { ...m }, transport: new DemoTransport(m.name) }))
      : savedMacs.map((m) => ({ mac: m, transport: transportForAddress(m.address) }))
    return list
  }, [demo, savedMacs])

  const emit = useCallback((macId: string, e: MacEvent) => {
    for (const l of [...listeners.current]) l(macId, e)
  }, [])

  // Je Mac eine Long-Poll-Schleife, nur solange die App im Vordergrund ist
  useEffect(() => {
    if (!active || !settingsLoaded || !loaded) return
    const ctrl = new AbortController()
    const setOne = (id: string, next: Pick<MacConn, 'state' | 'error' | 'latencyMs' | 'via'>) =>
      setStatus((prev) => {
        const p = prev[id]
        if (p && p.state === next.state && p.error === next.error && p.via === next.via && (next.latencyMs === null || p.latencyMs === next.latencyMs))
          return prev
        return { ...prev, [id]: { ...next, latencyMs: next.latencyMs ?? p?.latencyMs ?? null } }
      })

    for (const { mac, transport } of transports) {
      void (async () => {
        let seq = 0
        let boot: string | undefined
        let primed = false
        let wasOffline = false
        let backoff = 2000
        setOne(mac.id, { state: 'connecting', error: null, latencyMs: null, via: transport.kind })
        while (!ctrl.signal.aborted) {
          try {
            const t0 = Date.now()
            // Erster Aufruf ohne Warten: holt nur den aktuellen Stand (seq, bootId), alte Events werden verworfen
            const res = await transport.poll(primed ? seq : 0, primed ? 25 : 0, { boot, signal: ctrl.signal })
            if (ctrl.signal.aborted) break
            setOne(mac.id, { state: 'online', error: null, latencyMs: primed ? null : Date.now() - t0, via: transport.kind })
            if (!primed || res.reset || wasOffline) {
              // Nach Wiederverbindung oder Neustart des Macs: alles neu laden
              if (primed || wasOffline) emit(mac.id, { type: 'reset' })
            } else {
              for (const e of res.events) emit(mac.id, e)
            }
            seq = res.seq
            boot = res.bootId || boot
            primed = true
            wasOffline = false
            backoff = 2000
          } catch (err) {
            if (ctrl.signal.aborted || errorText(err) === ABORTED) break
            wasOffline = true
            setOne(mac.id, { state: 'offline', error: errorText(err), latencyMs: null, via: transport.kind })
            await sleep(backoff, ctrl.signal)
            backoff = Math.min(backoff * 2, 30_000)
          }
        }
      })()
    }
    // Zurück im Vordergrund: Daten können veraltet sein
    for (const { mac } of transports) emit(mac.id, { type: 'reset' })
    return () => ctrl.abort()
  }, [transports, active, settingsLoaded, loaded, emit])

  const conns = useMemo<MacConn[]>(
    () =>
      transports.map(({ mac, transport }) => ({
        mac,
        transport,
        state: status[mac.id]?.state ?? 'connecting',
        error: status[mac.id]?.error ?? null,
        latencyMs: status[mac.id]?.latencyMs ?? null,
        via: status[mac.id]?.via ?? transport.kind,
      })),
    [transports, status]
  )

  const conn = useCallback((macId: string | undefined) => conns.find((c) => c.mac.id === macId), [conns])

  const addMac = useCallback(
    async (address: string) => {
      const a = address.trim()
      if (!a) throw new Error('Bitte eine Adresse eingeben.')
      const hello: Hello = await transportForAddress(a).hello()
      const mac: SavedMac = { id: macIdFor(a), address: a, name: hello.deviceName || a }
      setSavedMacs((prev) => {
        const next = [...prev.filter((m) => m.id !== mac.id), mac]
        void writeJson(KEY, next)
        return next
      })
      // Erster echter Mac: Demo-Modus verlassen
      update({ demoMode: false })
      return mac
    },
    [update]
  )

  const removeMac = useCallback((id: string) => {
    setSavedMacs((prev) => {
      const next = prev.filter((m) => m.id !== id)
      void writeJson(KEY, next)
      return next
    })
  }, [])

  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn)
    return () => {
      listeners.current.delete(fn)
    }
  }, [])

  // Lokale Mitteilungen (Entscheidungen, fertige Threads) am selben Event-Strom
  useLocalNotifications(transports, subscribe, transports.length > 1)

  const value = useMemo(
    () => ({ demo, conns, savedMacs, loaded, conn, addMac, removeMac, subscribe }),
    [demo, conns, savedMacs, loaded, conn, addMac, removeMac, subscribe]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useRemote(): RemoteCtx {
  const v = useContext(Ctx)
  if (!v) throw new Error('useRemote außerhalb von RemoteProvider')
  return v
}
