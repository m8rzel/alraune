// Verbindungen zu den Macs: gespeicherte Macs (SecureStore) oder Demo-Macs, je Mac ein Transport und eine
// Long-Poll-Schleife (nur im Vordergrund). Events gehen an Abonnenten, die daraufhin ihre Daten neu laden.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import type { Device, Hello, RemoteEvent } from '@/api/contract'
import { deviceMatches } from './aggregate'
import { DEMO_MACS, DemoTransport } from '@/api/demo'
import { transportForAddress } from '@/api/select'
import { ABORTED, errorText, UnreachableError, type Transport, type TransportKind } from '@/api/transport'
import { useLocalNotifications } from '@/lib/notifications'
import { readList, writeJson } from '@/lib/storage'
import { useSettings } from './settings'
import { t } from '@/i18n'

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
  /** Offline, weil der Mac gar nicht antwortet (Netz, Tailscale) – nicht, weil er mit einem Fehler antwortet. */
  unreachable: boolean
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
/** Adressen, die der Nutzer entfernt hat: werden nicht wieder automatisch eingetragen. */
const DISMISSED_KEY = 'alraune.macs.dismissed'
/** Einmalig gesetzt, sobald die Macs aus der Build-Einstellung übernommen wurden. */
const SEEDED_KEY = 'alraune.macs.seeded'
/**
 * Macs, mit denen die App beim ersten Start schon verbunden ist (Tailscale-Adressen, kommagetrennt). Kommt beim Bauen
 * aus EXPO_PUBLIC_DEFAULT_MACS, z. B. in mobile/.env.local – so startet die eigene App direkt mit echten Daten.
 */
const DEFAULT_MACS: string[] = (process.env.EXPO_PUBLIC_DEFAULT_MACS ?? '')
  .split(',')
  .map((a: string) => a.trim())
  .filter(Boolean)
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
  const [status, setStatus] = useState<Record<string, Pick<MacConn, 'state' | 'error' | 'latencyMs' | 'via'> & { unreachable?: boolean }>>({})
  const listeners = useRef(new Set<Listener>())
  const [active, setActive] = useState(AppState.currentState === 'active')

  const [dismissed, setDismissed] = useState<string[]>([])
  const seedPending = useRef(false)
  useEffect(() => {
    void (async () => {
      let list = await readList<SavedMac>(KEY)
      const gone = await readList<string>(DISMISSED_KEY)
      setDismissed(gone)
      // Nur beim allerersten Start: die beim Bauen hinterlegten Macs eintragen (später entfernte bleiben weg)
      const seeded = (await readList<string>(SEEDED_KEY)).length > 0
      // Ohne hinterlegte Macs (z. B. Entwicklungsserver ohne .env.local) nichts markieren: ein späterer Build seedet noch
      if (!seeded && DEFAULT_MACS.length > 0) {
        void writeJson(SEEDED_KEY, ['1'])
        const seed = DEFAULT_MACS.filter((a) => !gone.includes(a))
        if (list.length === 0 && seed.length > 0) {
          list = seed.map((a) => ({ id: macIdFor(a), address: a, name: a }))
          void writeJson(KEY, list)
          seedPending.current = true
        }
      }
      setSavedMacs(list)
      setLoaded(true)
    })()
  }, [])
  // Mit echten Macs aus der Build-Einstellung startet die App nicht im Demo-Modus
  useEffect(() => {
    if (!loaded || !settingsLoaded || !seedPending.current) return
    seedPending.current = false
    update({ demoMode: false })
  }, [loaded, settingsLoaded, update])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'))
    return () => sub.remove()
  }, [])

  // Demo, solange eingeschaltet – Standard, solange kein Mac eingetragen ist
  const demo = settings.demoMode || (loaded && savedMacs.length === 0)
  const language = settings.language

  // Transporte je Adresse wiederverwenden: Ein neuer Name soll keine Verbindung neu aufbauen
  const [transportCache] = useState(() => new Map<string, Transport>())
  const transports = useMemo(() => {
    const list: { mac: SavedMac; transport: Transport }[] = demo
      ? DEMO_MACS.map((m) => {
          // Demo-Transporte tragen Zustand (Welt, Warteschlange): je Demo-Mac nur einmal anlegen
          // (per language: the sample data is written in the app language)
          const key = `demo:${m.id}:${language}`
          let transport = transportCache.get(key)
          if (!transport) transportCache.set(key, (transport = new DemoTransport(m.name)))
          return { mac: { ...m }, transport }
        })
      : savedMacs.map((m) => {
          let transport = transportCache.get(m.address)
          if (!transport) transportCache.set(m.address, (transport = transportForAddress(m.address)))
          return { mac: m, transport }
        })
    return list
  }, [demo, savedMacs, transportCache, language])
  // Die Poll-Schleifen hängen nur an Mac-IDs und Adressen, nicht an Namen
  const loopKey = `${demo ? `demo-${language}` : 'real'}:${transports.map((x) => `${x.mac.id}@${x.mac.address}`).join(',')}`
  const transportsRef = useRef(transports)
  useEffect(() => {
    transportsRef.current = transports
  })

  const emit = useCallback((macId: string, e: MacEvent) => {
    for (const l of [...listeners.current]) l(macId, e)
  }, [])

  const renameMac = useCallback((id: string, name: string) => {
    if (!name) return
    setSavedMacs((prev) => {
      if (!prev.some((m) => m.id === id && m.name !== name)) return prev
      const next = prev.map((m) => (m.id === id ? { ...m, name } : m))
      void writeJson(KEY, next)
      return next
    })
  }, [])

  // Weitere eigene Macs mit laufendem Alraune aus der Geräteliste eines verbundenen Macs übernehmen
  const dismissedRef = useRef(dismissed)
  useEffect(() => {
    dismissedRef.current = dismissed
  })
  const addDiscovered = useCallback((devices: Device[]) => {
    const found = devices.filter(
      (d) => !d.isSelf && d.online && d.leitstandRunning && d.tailscaleIp && !dismissedRef.current.some((address) => deviceMatches(d, { address, name: '' }))
    )
    if (found.length === 0) return
    setSavedMacs((prev) => {
      const fresh = found
        .filter((d) => !prev.some((m) => deviceMatches(d, m)))
        .map((d) => ({ id: macIdFor(d.tailscaleIp as string), address: d.tailscaleIp as string, name: d.name }))
      if (fresh.length === 0) return prev
      const next = [...prev, ...fresh]
      void writeJson(KEY, next)
      return next
    })
  }, [])

  // Je Mac eine Long-Poll-Schleife, nur solange die App im Vordergrund ist
  useEffect(() => {
    if (!active || !settingsLoaded || !loaded) return
    const ctrl = new AbortController()
    const setOne = (id: string, next: Pick<MacConn, 'state' | 'error' | 'latencyMs' | 'via'> & { unreachable?: boolean }) =>
      setStatus((prev) => {
        const p = prev[id]
        if (p && p.state === next.state && p.error === next.error && p.via === next.via && p.unreachable === next.unreachable && (next.latencyMs === null || p.latencyMs === next.latencyMs))
          return prev
        return { ...prev, [id]: { ...next, latencyMs: next.latencyMs ?? p?.latencyMs ?? null } }
      })

    const list = transportsRef.current
    for (const { mac, transport } of list) {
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
            // Beim ersten Kontakt den Anzeigenamen vom Mac übernehmen (er kann sich seit dem Eintragen geändert haben)
            if (!primed && !demo)
              void transport.call('remote.status').then((st) => !ctrl.signal.aborted && renameMac(mac.id, st.deviceName), () => {})
            if (!primed && !demo) void transport.call('devices.list').then((d) => !ctrl.signal.aborted && addDiscovered(d), () => {})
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
            setOne(mac.id, { state: 'offline', error: errorText(err), latencyMs: null, via: transport.kind, unreachable: err instanceof UnreachableError })
            await sleep(backoff, ctrl.signal)
            backoff = Math.min(backoff * 2, 30_000)
          }
        }
      })()
    }
    // Zurück im Vordergrund: Daten können veraltet sein
    for (const { mac } of list) emit(mac.id, { type: 'reset' })
    return () => ctrl.abort()
  }, [loopKey, active, settingsLoaded, loaded, emit, demo, renameMac, addDiscovered])

  const conns = useMemo<MacConn[]>(
    () =>
      transports.map(({ mac, transport }) => ({
        mac,
        transport,
        state: status[mac.id]?.state ?? 'connecting',
        error: status[mac.id]?.error ?? null,
        latencyMs: status[mac.id]?.latencyMs ?? null,
        via: status[mac.id]?.via ?? transport.kind,
        unreachable: status[mac.id]?.unreachable ?? false,
      })),
    [transports, status]
  )

  const conn = useCallback((macId: string | undefined) => conns.find((c) => c.mac.id === macId), [conns])

  const addMac = useCallback(
    async (address: string) => {
      const a = address.trim()
      if (!a) throw new Error(t('Please enter an address.'))
      const hello: Hello = await transportForAddress(a).hello()
      const mac: SavedMac = { id: macIdFor(a), address: a, name: hello.deviceName || a }
      setDismissed((prev) => {
        if (!prev.includes(a)) return prev
        const next = prev.filter((x) => x !== a)
        void writeJson(DISMISSED_KEY, next)
        return next
      })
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

  const removeMac = useCallback(
    (id: string) => {
      const gone = savedMacs.find((m) => m.id === id)
      if (!gone) return
      // Entfernte Macs nicht beim nächsten Verbinden wieder automatisch eintragen
      setDismissed((d) => {
        if (d.includes(gone.address)) return d
        const next = [...d, gone.address]
        void writeJson(DISMISSED_KEY, next)
        return next
      })
      setSavedMacs((prev) => {
        const next = prev.filter((m) => m.id !== id)
        void writeJson(KEY, next)
        return next
      })
    },
    [savedMacs]
  )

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
  if (!v) throw new Error('useRemote outside of RemoteProvider')
  return v
}
