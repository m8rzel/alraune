// Threads über alle Macs und Projekte, für Seitenleiste und die Seite „Alle Threads“: ein Ladevorgang je Mac,
// dazu die angepinnten Projekte. Inbox-Chats heißen „Ohne Projekt“.
import { Pressable, View } from 'react-native'
import { INBOX_NAME, INBOX_PROJECT_ID, type Project, type Thread } from '@/api/contract'
import { relTime, statusDot } from '@/lib/format'
import { useMacsData } from '@/state/data'
import { useTheme } from '@/theme'
import { Dot, Txt } from './ui'

export interface ThreadEntry {
  thread: Thread
  project: string
  macId: string
  deviceName: string
}

export interface PinnedProject {
  project: Project
  macId: string
  deviceName: string
}

interface MacThreads {
  threads: ThreadEntry[]
  pinned: PinnedProject[]
}

/** Alle Threads (neueste zuerst) und angepinnte Projekte; gesperrte Projekte kommen von dem Mac, auf dem sie laufen. */
export function useAllThreads(key: string) {
  const r = useMacsData<MacThreads>(
    key,
    async (t, conn) => {
      const ps = (await t.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      const lists = await Promise.all(
        ps.map(async (p) =>
          (await t.call('threads.list', p.id)).map((thread) => ({
            thread,
            project: p.id === INBOX_PROJECT_ID ? INBOX_NAME : p.name,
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
  const pinned = r.results.flatMap((x) => x.data?.pinned ?? []).sort((a, b) => a.project.name.localeCompare(b.project.name, 'de'))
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
