// Threads across all Macs and projects, for the sidebar and the "All threads" page: one load per Mac,
// plus the pinned projects. Inbox chats are called "No project"; the "Chats" tab lists only them.
import { Pressable, View } from 'react-native'
import { Pin } from 'lucide-react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, type Thread } from '@/api/contract'
import { getLocale, t } from '@/i18n'
import { needsYou, relTime, threadDot } from '@/lib/format'
import type { ProjectRef } from '@/state/aggregate'
import { useStableOrder } from '@/lib/stableOrder'
import { useMacsData } from '@/state/data'
import { useTheme } from '@/theme'
import { Dot, Txt } from './ui'

export interface ThreadEntry {
  thread: Thread
  project: string
  /** Chat without a project (from the built-in project, incl. individually shared chats). */
  chat: boolean
  macId: string
  deviceName: string
}

export type PinnedProject = ProjectRef

interface MacThreads {
  threads: ThreadEntry[]
  pinned: PinnedProject[]
}

const isRunning = (x: ThreadEntry) => x.thread.status === 'running' || x.thread.status === 'queued'
const entryKey = (x: ThreadEntry) => `${x.macId}:${x.thread.id}`
const newestFirst = (a: ThreadEntry, b: ThreadEntry) => b.thread.updatedAt.localeCompare(a.thread.updatedAt)

/** All threads (newest first) and pinned projects; locked projects come from the Mac they run on. */
export function useAllThreads(key: string) {
  const r = useMacsData<MacThreads>(
    key,
    async (tp, conn) => {
      const ps = (await tp.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      // Chats without a project are not in projects.list, but belong in the list (older Macs do not know them)
      const sources = ps.some((p) => p.id === INBOX_PROJECT_ID) ? ps : [...ps, { id: INBOX_PROJECT_ID, name: t(INBOX_LABEL) }]
      const lists = await Promise.all(
        sources.map(async (p) =>
          (await tp.call('threads.list', p.id).catch((err: unknown) => (p.id === INBOX_PROJECT_ID ? [] : Promise.reject(err)))).map((thread) => ({
            thread,
            project: p.id === INBOX_PROJECT_ID ? t(INBOX_LABEL) : p.name,
            chat: p.id === INBOX_PROJECT_ID,
            macId: conn.mac.id,
            deviceName: conn.mac.name,
          }))
        )
      )
      const pinned = ps.filter((p) => p.pinned && p.id !== INBOX_PROJECT_ID).map((project) => ({ project, macId: conn.mac.id, deviceName: conn.mac.name }))
      return { threads: lists.flat(), pinned }
    },
    (e) => e.type === 'thread.updated' || e.type === 'projects.changed' || e.type === 'project.updated'
  )
  const threads = useStableOrder(r.results.flatMap((x) => x.data?.threads ?? []).sort(newestFirst), entryKey, isRunning)
  // A project that is free on several Macs only once (like mergeProjects)
  const seen = new Set<string>()
  const pinned = r.results
    .flatMap((x) => x.data?.pinned ?? [])
    .filter((p) => (seen.has(p.project.id) ? false : (seen.add(p.project.id), true)))
    .sort((a, b) => a.project.name.localeCompare(b.project.name, getLocale()))
  const error = r.results.find((x) => x.error)?.error ?? null
  return { threads, pinned, loading: r.loading, error }
}

/** Only the chats without a project, newest first. */
export function useChats() {
  const r = useMacsData<ThreadEntry[]>(
    'chats',
    async (tp, conn) =>
      (await tp.call('threads.list', INBOX_PROJECT_ID)).map((thread) => ({ thread, project: t(INBOX_LABEL), chat: true, macId: conn.mac.id, deviceName: conn.mac.name })),
    (e) => e.type === 'thread.updated' || e.type === 'projects.changed'
  )
  const threads = useStableOrder(r.results.flatMap((x) => x.data ?? []).sort(newestFirst), entryKey, isRunning)
  const error = r.results.find((x) => x.error)?.error ?? null
  return { threads, loading: r.loading, error, reload: r.reload }
}

export function matchesThread(x: ThreadEntry, needle: string): boolean {
  return !needle || x.thread.title.toLowerCase().includes(needle) || x.project.toLowerCase().includes(needle)
}

/** `hideProject`: in lists that only hold chats, "No project" on every row says nothing. */
export function ThreadRow({ x, active, showDevice, hideProject, onPress, onLongPress }: { x: ThreadEntry; active?: boolean; showDevice: boolean; hideProject?: boolean; onPress: () => void; onLongPress?: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityHint={onLongPress ? t('Long press for more options') : undefined}
      accessibilityRole="button"
      accessibilityLabel={`${x.thread.title}, ${x.project}`}
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 52,
        paddingVertical: 7,
        paddingHorizontal: 14,
        borderRadius: 14,
        backgroundColor: active ? c.raised2 : pressed ? c.hover : 'transparent',
      })}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt size={15} weight={needsYou(x.thread.status) ? 'semibold' : 'regular'} lines={1}>
          {x.thread.title}
        </Txt>
        <Txt size={12.5} color={c.muted} lines={1}>
          {[hideProject ? null : x.project, showDevice ? x.deviceName : null, relTime(x.thread.updatedAt)].filter(Boolean).join(' · ')}
        </Txt>
      </View>
      <Dot kind={threadDot(x.thread)} size={7} />
    </Pressable>
  )
}

export function PinnedRow({ p, onPress }: { p: PinnedProject; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Projekt ${p.project.name}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 14, borderRadius: 14, backgroundColor: pressed ? c.hover : 'transparent' })}
    >
      <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: p.project.color }} />
      <Txt size={15} lines={1} style={{ flex: 1 }}>
        {p.project.name}
      </Txt>
      <Pin size={14} color={c.muted} strokeWidth={1.8} />
    </Pressable>
  )
}
