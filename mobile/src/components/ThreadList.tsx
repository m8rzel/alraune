// Threads across all Macs and projects, for the sidebar and the "All threads" page: one load per Mac. Inbox chats are called "No project"; the "Chats" tab lists only them.
import { Pressable, View } from 'react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, type Thread } from '@/api/contract'
import { t } from '@/i18n'
import { needsYou, relTime, threadDot } from '@/lib/format'
import { useStableOrder } from '@/lib/stableOrder'
import { useMacsData } from '@/state/data'
import { useTheme } from '@/theme'
import { ProjectIcon } from './ProjectIcon'
import { Dot, HarnessBadge, Txt } from './ui'

export interface ThreadEntry {
  thread: Thread
  project: string
  color: string | null
  /** Chat without a project (from the built-in project, incl. individually shared chats). */
  chat: boolean
  macId: string
  deviceName: string
}

const isRunning = (x: ThreadEntry) => x.thread.status === 'running' || x.thread.status === 'queued'
const entryKey = (x: ThreadEntry) => `${x.macId}:${x.thread.id}`
const newestFirst = (a: ThreadEntry, b: ThreadEntry) => b.thread.updatedAt.localeCompare(a.thread.updatedAt)

/** All threads, newest first; those of locked projects come from the Mac they run on. */
export function useAllThreads(key: string) {
  const r = useMacsData<ThreadEntry[]>(
    key,
    async (tp, conn) => {
      const ps = (await tp.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      // Chats without a project are not in projects.list, but belong in the list (older Macs do not know them)
      const sources = ps.some((p) => p.id === INBOX_PROJECT_ID) ? ps : [...ps, { id: INBOX_PROJECT_ID, name: t(INBOX_LABEL), color: null }]
      const lists = await Promise.all(
        sources.map(async (p) =>
          (await tp.call('threads.list', p.id).catch((err: unknown) => (p.id === INBOX_PROJECT_ID ? [] : Promise.reject(err)))).map((thread) => ({
            thread,
            project: p.id === INBOX_PROJECT_ID ? t(INBOX_LABEL) : p.name,
            color: p.color,
            chat: p.id === INBOX_PROJECT_ID,
            macId: conn.mac.id,
            deviceName: conn.mac.name,
          }))
        )
      )
      return lists.flat()
    },
    (e) => e.type === 'thread.updated' || e.type === 'projects.changed' || e.type === 'project.updated'
  )
  const threads = useStableOrder(r.results.flatMap((x) => x.data ?? []).sort(newestFirst), entryKey, isRunning)
  const error = r.results.find((x) => x.error)?.error ?? null
  return { threads, loading: r.loading, error }
}

/** Only the chats without a project, newest first. */
export function useChats() {
  const r = useMacsData<ThreadEntry[]>(
    'chats',
    async (tp, conn) =>
      (await tp.call('threads.list', INBOX_PROJECT_ID)).map((thread) => ({ thread, project: t(INBOX_LABEL), color: null, chat: true, macId: conn.mac.id, deviceName: conn.mac.name })),
    (e) => e.type === 'thread.updated' || e.type === 'projects.changed'
  )
  const threads = useStableOrder(r.results.flatMap((x) => x.data ?? []).sort(newestFirst), entryKey, isRunning)
  const error = r.results.find((x) => x.error)?.error ?? null
  return { threads, loading: r.loading, error, reload: r.reload }
}

export function matchesThread(x: ThreadEntry, needle: string): boolean {
  return !needle || x.thread.title.toLowerCase().includes(needle) || x.project.toLowerCase().includes(needle)
}

/** Icon of the project, for chats the initials of the agent. `hideProject`: in lists that only hold chats, "No project" on every row says nothing. */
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
        gap: 12,
        minHeight: 52,
        paddingVertical: 7,
        paddingHorizontal: 14,
        borderRadius: 14,
        backgroundColor: active ? c.raised2 : pressed ? c.hover : 'transparent',
      })}
    >
      {x.chat ? <HarnessBadge harness={x.thread.harness} size={26} /> : <ProjectIcon macId={x.macId} id={x.thread.projectId} name={x.project} color={x.color} size={26} />}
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
