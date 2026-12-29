// Projects of all Macs and what the Macs' sidebars look like (order, symbols, own images), once for the whole app.
// The look is kept on the phone, so projects show their logos right after the start; only images that changed are loaded again.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Project, RunaOverview, SidebarView } from '@/api/contract'
import { RemoteCallError, type Transport } from '@/api/transport'
import { readJsonSync, writeJsonSync } from '@/lib/localFiles'
import { firstLook, type MacProjects } from '@/lib/sidebar'
import { isNewSince } from '@/lib/sidebarOrder'
import { useMacsData } from './data'
import { useRemote } from './remote'

const FILE = 'sidebar.json'
const SEEN_FILE = 'projects-seen.json'
/** Images per call, so that no single answer gets big. */
const BATCH = 20
/** Messages change the last activity, but a busy Mac sends many of them. */
const AFTER_MESSAGE_MS = 2000

type Images = Record<string, { version: string; uri: string }>
interface MacLook {
  /** null = the Mac does not tell its order and symbols (older version) */
  view: SidebarView | null
  images: Images
}

interface SidebarCtx {
  macs: MacProjects[]
  loading: boolean
  error: string | null
  looks: Record<string, MacLook>
  /** Mac id → Runa's tasks; missing on Macs that do not know her. */
  runa: Record<string, RunaOverview>
  /** Coordinators that are working, key `${macId}:${projectId}`. */
  busy: Record<string, boolean>
  /** Is there something new since the project was last open, on its Mac or on this phone? */
  isUnread: (macId: string, projectId: string, unreadAt: string | null) => boolean
  markSeen: (macId: string, projectId: string, unreadAt: string) => void
}

const Ctx = createContext<SidebarCtx | null>(null)

const isImage = (x: unknown): x is string => typeof x === 'string' && x.startsWith('data:image/')
const imagesOf = (got: Record<string, string>, versionOf: (id: string) => string): Images =>
  Object.fromEntries(Object.entries(got).flatMap(([id, uri]) => (isImage(uri) ? [[id, { version: versionOf(id), uri }]] : [])))

async function loadLook(tp: Transport, before: MacLook | undefined, oldImages: () => Promise<Images>): Promise<MacLook> {
  let view: SidebarView
  try {
    view = await tp.call('sidebar.view')
  } catch (err) {
    // The channel by name: a phone that is not recognized yet gets a 403 too, and must not lose what it knows
    if (!(err instanceof RemoteCallError) || err.status !== 403 || !err.message.includes('sidebar.view')) throw err
    return { view: null, images: await oldImages() }
  }
  const images: Images = {}
  const missing: string[] = []
  for (const [id, version] of Object.entries(view.images)) {
    const have = before?.images[id]
    // An outdated image stays until the new one is here
    if (have) images[id] = have
    if (have?.version !== version) missing.push(id)
  }
  for (let i = 0; i < missing.length; i += BATCH) {
    // Failed: the next change tries again, as the version still differs
    const got = await tp.call('sidebar.images', missing.slice(i, i + BATCH)).catch(() => ({}))
    Object.assign(images, imagesOf(got, (id) => view.images[id]))
  }
  return { view, images }
}

export function SidebarProvider({ children }: { children: ReactNode }) {
  const { demo, subscribe, savedMacs, loaded } = useRemote()
  const [stored] = useState<Record<string, MacLook>>(() => readJsonSync(FILE) ?? {})
  const latest = useRef<Record<string, MacLook>>(stored)
  /** Older Macs hand out all images at once and in full size: once per app start is enough. */
  const oldImages = useRef(new Map<string, Images>())
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [seen, setSeen] = useState<Record<string, string>>(() => readJsonSync(SEEN_FILE) ?? {})

  const projects = useMacsData<Project[]>(
    'sidebar-projects',
    (tp) => tp.call('projects.list'),
    (e) => e.type === 'projects.changed' || e.type === 'project.updated' || (e.type === 'message.created' && AFTER_MESSAGE_MS)
  )
  const look = useMacsData<MacLook>(
    'sidebar-look',
    async (tp, conn) => {
      const id = conn.mac.id
      const next = await loadLook(tp, latest.current[id], async () => {
        const have = oldImages.current.get(id)
        if (have) return have
        try {
          const got = imagesOf(await tp.call('projects.icons'), () => 'old')
          oldImages.current.set(id, got)
          return got
        } catch {
          return latest.current[id]?.images ?? {}
        }
      })
      // Seen and opened change often; the file with all images is only written when the look did
      const same = JSON.stringify(latest.current[id]) === JSON.stringify(next)
      latest.current = { ...latest.current, [id]: next }
      // The demo Macs never get into the file
      if (!demo && !same) writeJsonSync(FILE, Object.fromEntries(savedMacs.flatMap((m) => (latest.current[m.id] ? [[m.id, latest.current[m.id]]] : []))))
      return next
    },
    (e) => e.type === 'sidebar.updated' || e.type === 'library.updated' || e.type === 'projects.changed'
  )
  // Macs that were removed drop out of the file, also the last one
  useEffect(() => {
    if (!loaded) return
    const file = readJsonSync<Record<string, MacLook>>(FILE) ?? {}
    const kept = Object.entries(file).filter(([id]) => savedMacs.some((m) => m.id === id))
    if (kept.length < Object.keys(file).length) writeJsonSync(FILE, Object.fromEntries(kept))
  }, [loaded, savedMacs])
  const runaData = useMacsData<RunaOverview | null>('sidebar-runa', (tp) => tp.call('runa.overview').catch(() => null), (e) => e.type === 'runa.updated')

  const looks: Record<string, MacLook> = {}
  for (const r of look.results) {
    const x = r.data ?? stored[r.conn.mac.id]
    if (x) looks[r.conn.mac.id] = x
  }
  const runa: Record<string, RunaOverview> = {}
  for (const r of runaData.results) if (r.data) runa[r.conn.mac.id] = r.data
  // Always all Macs in the order in which they were added, also while one of them has not answered yet
  const macs: MacProjects[] = projects.results.map((r) => ({ macId: r.conn.mac.id, deviceName: r.conn.mac.name, projects: r.data ?? [], view: looks[r.conn.mac.id]?.view ?? null }))

  useEffect(
    () =>
      subscribe((macId, e) => {
        if (e.type === 'coordinator.busy') setBusy((b) => ({ ...b, [`${macId}:${e.projectId}`]: e.busy }))
        if (e.type === 'reset') setBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith(`${macId}:`))))
      }),
    [subscribe]
  )

  const markSeen = useCallback((macId: string, projectId: string, unreadAt: string) => {
    const key = `${macId}:${projectId}`
    setSeen((s) => (s[key] && s[key] >= unreadAt ? s : { ...s, [key]: unreadAt }))
  }, [])
  useEffect(() => {
    if (!demo) writeJsonSync(SEEN_FILE, seen)
  }, [seen, demo])
  const isUnread = (macId: string, projectId: string, unreadAt: string | null): boolean => {
    const view = looks[macId]?.view
    const here = seen[`${macId}:${projectId}`]
    return !!view?.unread.includes(projectId) || (isNewSince(unreadAt, view?.seen[projectId]) && isNewSince(unreadAt, here))
  }

  return (
    <Ctx.Provider value={{ macs, loading: projects.loading, error: projects.results.find((r) => r.error)?.error ?? null, looks, runa, busy, isUnread, markSeen }}>{children}</Ctx.Provider>
  )
}

export function useSidebar(): SidebarCtx {
  const x = useContext(Ctx)
  if (!x) throw new Error('SidebarProvider is missing')
  return x
}

/**
 * Chosen symbol and own image of a project. A project that ran on another Mac before may have them only there,
 * so without an answer from its own Mac the others count.
 */
export function useProjectLook(macId: string | undefined, projectId: string): { symbol: string | null; image: string | null } {
  const { macs, looks } = useSidebar()
  return firstLook([macId, ...macs.map((m) => m.macId)].map((id) => ({ symbol: looks[id ?? '']?.view?.symbols[projectId], image: looks[id ?? '']?.images[projectId]?.uri })))
}
