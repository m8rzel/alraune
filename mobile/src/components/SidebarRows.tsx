// Rows of the sidebar for projects and artifacts, and the notice about interrupted threads (as on the desktop,
// Sidebar.tsx and InterruptedNotice.tsx).
import { useState } from 'react'
import { Alert, Pressable, View } from 'react-native'
import { Box, ChartColumn, CirclePause, File, FileText, Globe, Image as ImageIcon, Palette, Presentation, Sheet, X, type LucideIcon } from 'lucide-react-native'
import type { InterruptedNotice as Notice, Thread } from '@/api/contract'
import { t, tn } from '@/i18n'
import { mandateState } from '@/lib/runa'
import type { ArtifactRef, ProjectRef } from '@/lib/sidebar'
import { projectDot, summarizeThreads, type DotKind as ProjectDotKind } from '@/lib/sidebarOrder'
import type { DotKind } from '@/lib/threadStatus'
import { useAction } from '@/lib/useAction'
import { useMacsData } from '@/state/data'
import { useSidebar } from '@/state/sidebar'
import { useTheme } from '@/theme'
import { ProjectIcon } from './ProjectIcon'
import { LeafIcon } from './runa/parts'
import { Button, Dot, IconButton, Txt } from './ui'

const DOT: Record<NonNullable<ProjectDotKind>, DotKind> = { needs_you: 'wait', running: 'busy', elsewhere: 'off', unread: 'new' }

/** Dot of a project from its threads, same meaning and order as on the desktop. */
export function useProjectDot(threads: { thread: Thread; macId: string }[]): (p: ProjectRef) => DotKind {
  const { busy, isUnread } = useSidebar()
  return (p) => {
    const own = threads.filter((x) => x.macId === p.macId && x.thread.projectId === p.project.id).map((x) => x.thread)
    const activity = summarizeThreads(own, !!busy[`${p.macId}:${p.project.id}`])
    const kind = projectDot(p.project, activity, isUnread(p.macId, p.project.id, activity.unreadAt))
    return kind ? DOT[kind] : 'none'
  }
}

export function ProjectRow({ p, dot, active, showDevice, onPress }: { p: ProjectRef; dot: DotKind; active?: boolean; showDevice?: boolean; onPress: () => void }) {
  const { c } = useTheme()
  const { runa } = useSidebar()
  const overview = runa[p.macId]
  const mandate = overview?.mandates.find((m) => m.projectId === p.project.id)
  const task = mandate ? mandateState(mandate, overview.busy.includes(p.project.id)) : null
  const where = p.project.lockedByDevice ? t('running on {device}', { device: p.project.lockedByDevice }) : showDevice ? p.deviceName : null
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[t('Project {name}', { name: p.project.name }), where, task?.label].filter(Boolean).join(', ')}
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14, borderRadius: 14, backgroundColor: active ? c.raised2 : pressed ? c.hover : 'transparent' })}
    >
      <ProjectIcon macId={p.macId} id={p.project.id} name={p.project.name} color={p.project.color} size={26} />
      <Txt size={15} lines={1} style={{ flex: 1 }}>
        {p.project.name}
      </Txt>
      {where ? (
        <Txt size={12} color={c.muted} lines={1} style={{ maxWidth: 110 }}>
          {p.project.lockedByDevice ?? p.deviceName}
        </Txt>
      ) : null}
      {task ? <LeafIcon leaf={task.leaf} size={15} /> : null}
      <Dot kind={dot} size={7} />
    </Pressable>
  )
}

/** Content kinds as on the desktop (renderer/src/components/library/types.tsx); unknown ones get the file symbol. */
const TYPE_STYLE: Record<string, { color: string; icon: LucideIcon }> = {
  document: { color: '#3E6FD9', icon: FileText },
  slides: { color: '#B8642E', icon: Presentation },
  table: { color: '#2E8A57', icon: Sheet },
  design: { color: '#7E5AD8', icon: Palette },
  model: { color: '#C2571A', icon: Box },
  data: { color: '#D0473B', icon: ChartColumn },
  image: { color: '#1F8A8A', icon: ImageIcon },
  link: { color: '#5D6B82', icon: Globe },
}
const OTHER = { color: '#76767E', icon: File }

export function ArtifactRow({ r, onPress }: { r: ArtifactRef; onPress: () => void }) {
  const { c } = useTheme()
  const { color, icon: Icon } = TYPE_STYLE[r.artifact.type] ?? OTHER
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={r.artifact.title}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14, borderRadius: 14, backgroundColor: pressed ? c.hover : 'transparent' })}
    >
      <View style={{ width: 26, alignItems: 'center' }}>
        <Icon size={18} color={color} strokeWidth={1.8} />
      </View>
      <Txt size={15} lines={1} style={{ flex: 1 }}>
        {r.artifact.title}
      </Txt>
    </Pressable>
  )
}

/** Threads that were interrupted and do not continue by themselves. Macs that do not tell them show nothing. */
export function InterruptedNotice({ onOpen }: { onOpen: (threadId: string, macId: string) => void }) {
  const { c } = useTheme()
  const act = useAction()
  const notice = useMacsData<Notice | null>('interrupted', (tp) => tp.call('threads.interruptedNotice').catch(() => null), (e) => e.type === 'thread.updated')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const found = notice.results.flatMap((r) => (r.data?.threads.length ? [{ conn: r.conn, threads: r.data.threads }] : []))
  const n = found.reduce((sum, x) => sum + x.threads.length, 0)
  if (!n) return null

  const resumeAll = async () => {
    setBusy(true)
    const failed: string[] = []
    let resumed = 0
    await act(async () => {
      for (const { conn } of found) {
        const r = await conn.transport.call('threads.resumeInterrupted')
        resumed += r.resumed
        failed.push(...r.failed.map((f) => f.message))
      }
    })
    setBusy(false)
    void notice.reload()
    if (failed.length) Alert.alert(t('{resumed} resumed, {failed} not', { resumed, failed: failed.length }), failed[0])
  }
  const hide = async () => {
    await act(() => Promise.all(found.map(({ conn }) => conn.transport.call('threads.dismissInterrupted'))))
    void notice.reload()
  }

  return (
    <View style={{ marginHorizontal: 6, marginVertical: 8, padding: 12, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.bg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <CirclePause size={17} color={c.warn} strokeWidth={1.9} />
        <Txt size={14} style={{ flex: 1 }}>
          {tn(n, '{count} thread was interrupted.', '{count} threads were interrupted.')}
        </Txt>
        <IconButton size={28} label={t('Hide notice')} onPress={() => void hide()} icon={<X size={16} color={c.muted} strokeWidth={1.8} />} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button title={n === 1 ? t('Resume') : t('Resume all')} height={36} busy={busy} onPress={() => void resumeAll()} />
        <Button title={open ? t('Hide list') : t('View one by one')} height={36} variant="sec" onPress={() => setOpen(!open)} />
      </View>
      {open
        ? found.flatMap(({ conn, threads }) =>
            threads.map((th) => (
              <Pressable
                key={`${conn.mac.id}:${th.threadId}`}
                onPress={() => {
                  onOpen(th.threadId, conn.mac.id)
                  // Viewed: leaves the notice, as on the desktop (resuming then happens in the thread itself)
                  void conn.transport.call('threads.dismissInterrupted', [th.threadId]).catch(() => {})
                }}
                accessibilityRole="button"
                accessibilityLabel={`${th.title}, ${th.projectName}`}
                style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
              >
                <Txt size={14} lines={1}>
                  {th.title}
                </Txt>
                <Txt size={12} color={c.muted} lines={1}>
                  {th.projectName}
                </Txt>
              </Pressable>
            ))
          )
        : null}
    </View>
  )
}
