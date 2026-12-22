// Connections to the Macs: saved Macs (SecureStore) or demo Macs, per Mac one transport and one
// long-poll loop (only in the foreground). Events go to subscribers, which then reload their data.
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
  /** Tailscale IP or MagicDNS name, optionally with :port. */
  address: string
  /** Device name from /leitstand/hello. */
  name: string
}

export type ConnState = 'connecting' | 'online' | 'offline'

export interface MacConn {
  mac: SavedMac
  transport: Transport
  state: ConnState
  error: string | null
  /** Duration of the first response in ms (display "direct, 18 ms"). */
  latencyMs: number | null
  via: TransportKind
  /** Offline because the Mac does not answer at all (network, Tailscale) – not because it answers with an error. */
  unreachable: boolean
}

/** Event of a Mac; `reset` means: reload everything (Mac restarted, buffer overflowed, connection back). */
export type MacEvent = RemoteEvent | { type: 'reset' }
type Listener = (macId: string, e: MacEvent) => void

interface RemoteCtx {
  demo: boolean
  conns: MacConn[]
  savedMacs: SavedMac[]
  loaded: boolean
  conn: (macId: string | undefined) => MacConn | undefined
  /** Check a Mac by address (/hello) and save it. */
  addMac: (address: string) => Promise<SavedMac>
  removeMac: (id: string) => void
  subscribe: (fn: Listener) => () => void
}

const KEY = 'alraune.macs'
/** Addresses the user has removed: they are not added again automatically. */
const DISMISSED_KEY = 'alraune.macs.dismissed'
/** Set once, as soon as the Macs from the build setting have been taken over. */
const SEEDED_KEY = 'alraune.macs.seeded'
/**
 * Macs the app is already connected to on the first launch (Tailscale addresses, comma-separated). Comes at build time
 * from EXPO_PUBLIC_DEFAULT_MACS, e.g. in mobile/.env.local – so your own app starts directly with real data.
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
      // Only on the very first launch: add the Macs stored at build time (ones removed later stay away)
      const seeded = (await readList<string>(SEEDED_KEY)).length > 0
      // Without stored Macs (e.g. dev server without .env.local) mark nothing: a later build still seeds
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
  // With real Macs from the build setting the app does not start in demo mode
  useEffect(() => {
    if (!loaded || !settingsLoaded || !seedPending.current) return
    seedPending.current = false
    update({ demoMode: false })
  }, [loaded, settingsLoaded, update])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'))
    return () => sub.remove()
  }, [])

  // Demo as long as it is switched on – the default as long as no Mac is registered
  const demo = settings.demoMode || (loaded && savedMacs.length === 0)
  const language = settings.language

  // Reuse transports per address: a new name should not rebuild a connection
  const [transportCache] = useState(() => new Map<string, Transport>())
  const transports = useMemo(() => {
    const list: { mac: SavedMac; transport: Transport }[] = demo
      ? DEMO_MACS.map((m) => {
          // Demo transports carry state (world, queue): create only once per demo Mac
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
  // The poll loops depend only on Mac IDs and addresses, not on names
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

  // Take over more of your own Macs running Alraune from the device list of a connected Mac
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

  // One long-poll loop per Mac, only while the app is in the foreground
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
            // First call without waiting: only fetches the current state (seq, bootId), old events are discarded
            const res = await transport.poll(primed ? seq : 0, primed ? 25 : 0, { boot, signal: ctrl.signal })
            if (ctrl.signal.aborted) break
            setOne(mac.id, { state: 'online', error: null, latencyMs: primed ? null : Date.now() - t0, via: transport.kind })
            // On first contact take over the display name from the Mac (it may have changed since it was added)
            if (!primed && !demo)
              void transport.call('remote.status').then((st) => !ctrl.signal.aborted && renameMac(mac.id, st.deviceName), () => {})
            if (!primed && !demo) void transport.call('devices.list').then((d) => !ctrl.signal.aborted && addDiscovered(d), () => {})
            if (!primed || res.reset || wasOffline) {
              // After reconnecting or a restart of the Mac: reload everything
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
    // Back in the foreground: data may be stale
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
      // First real Mac: leave demo mode
      update({ demoMode: false })
      return mac
    },
    [update]
  )

  const removeMac = useCallback(
    (id: string) => {
      const gone = savedMacs.find((m) => m.id === id)
      if (!gone) return
      // Do not automatically add removed Macs again on the next connect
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

  // Local notifications (decisions, finished threads) on the same event stream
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
