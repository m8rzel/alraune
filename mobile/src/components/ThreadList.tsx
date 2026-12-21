// Threads über alle Macs und Projekte, für Seitenleiste und die Seite „Alle Threads“: ein Ladevorgang je Mac,
// dazu die angepinnten Projekte. Inbox-Chats heißen „Ohne Projekt“.
import { Pressable, View } from 'react-native'
import { Pin } from 'lucide-react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, type Thread } from '@/api/contract'
import { getLocale, t } from '@/i18n'
import { relTime, statusDot } from '@/lib/format'
import type { ProjectRef } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useTheme } from '@/theme'
import { Dot, Txt } from './ui'

export interface ThreadEntry {
  thread: Thread
  project: string
  macId: string
  deviceName: string
}

export type PinnedProject = ProjectRef

interface MacThreads {
  threads: ThreadEntry[]
  pinned: PinnedProject[]
}

/** Alle Threads (neueste zuerst) und angepinnte Projekte; gesperrte Projekte kommen von dem Mac, auf dem sie laufen. */
export function useAllThreads(key: string) {
  const r = useMacsData<MacThreads>(
    key,
    async (tp, conn) => {
      const ps = (await tp.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      // Chats ohne Projekt stehen nicht in projects.list, gehören aber in die Liste (ältere Macs kennen sie nicht)
      const sources = ps.some((p) => p.id === INBOX_PROJECT_ID) ? ps : [...ps, { id: INBOX_PROJECT_ID, name: t(INBOX_LABEL) }]
      const lists = await Promise.all(
        sources.map(async (p) =>
          (await tp.call('threads.list', p.id).catch((err: unknown) => (p.id === INBOX_PROJECT_ID ? [] : Promise.reject(err)))).map((thread) => ({
            thread,
            project: p.id === INBOX_PROJECT_ID ? t(INBOX_LABEL) : p.name,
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
  const threads = r.results.flatMap((x) => x.data?.threads ?? []).sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))
  // Ein Projekt, das auf mehreren Macs frei liegt, nur einmal (wie mergeProjects)
  const seen = new Set<string>()
  const pinned = r.results
    .flatMap((x) => x.data?.pinned ?? [])
    .filter((p) => (seen.has(p.project.id) ? false : (seen.add(p.project.id), true)))
    .sort((a, b) => a.project.name.localeCompare(b.project.name, getLocale()))
  const error = r.results.find((x) => x.error)?.error ?? null
  return { threads, pinned, loading: r.loading, error }
}

export function matchesThread(x: ThreadEntry, needle: string): boolean {
  return !needle || x.thread.title.toLowerCase().includes(needle) || x.project.toLowerCase().includes(needle)
}

export function ThreadRow({ x, active, showDevice, onPress }: { x: ThreadEntry; active?: boolean; showDevice: boolean; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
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
        <Txt size={15} weight={x.thread.unread ? 'semibold' : 'regular'} lines={1}>
          {x.thread.title}
        </Txt>
        <Txt size={12.5} color={c.muted} lines={1}>
          {[x.project, showDevice ? x.deviceName : null, relTime(x.thread.updatedAt)].filter(Boolean).join(' · ')}
        </Txt>
      </View>
      <Dot kind={statusDot(x.thread.status)} size={7} />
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
