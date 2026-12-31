import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, MessageCircle, MoreHorizontal, Search, Trash2 } from 'lucide-react'
import type { Artifact, Decision, Thread } from '@shared/types'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { useOpenContent } from '../../lib/contentTabs'
import { DecisionCard } from '../../components/DecisionCard'
import { confirmDeleteThread } from '../../components/deleteThread'
import { MenuButton, useContextMenu, type MenuEntry } from '../../components/Menu'
import { Empty, HarnessBadge, StatusIcon } from '../../components/ui'
import { invoke, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { useStableOrder } from '../../lib/stableOrder'
import { cx, GROUP_LABELS, relTime, STATUS_GROUP, type StatusGroup } from '../../lib/format'
import { useProjectData } from './ProjectData'
import { ArtifactCarousel } from './ArtifactCarousel'
import { t } from '@shared/i18n'
import { GROUP_ORDER, newestFirst } from '@shared/sidebar-order'

const reasonCache = new Map<string, string>()

/** Harness badge that loads the routing rationale on hover. */
function ReasonBadge({ thread }: { thread: Thread }) {
  const [reason, setReason] = useState(reasonCache.get(thread.id))
  return (
    <span
      onMouseEnter={() => {
        if (reasonCache.has(thread.id)) return
        invoke('threads.get', thread.id)
          .then((d) => {
            const r = d.routing?.reason ?? t('Started without a rule')
            reasonCache.set(thread.id, r)
            setReason(r)
          })
          .catch(() => setReason(t('Reason not available')))
      }}
    >
      <HarnessBadge harness={thread.harness} title={reason ?? t('Loading reason …')} />
    </span>
  )
}

/** Click opens the thread, "···" on hover (and right-click) deletes it, like the chats in the sidebar. */
function ThreadRow({ thread: th, decision, rowRef, onAnswered }: { thread: Thread; decision?: Decision; rowRef: (el: HTMLElement | null) => void; onAnswered: () => void }) {
  const s = useStore()
  const { project } = useProjectData()
  const [menuOpen, setMenuOpen] = useState(false)
  const open = () => s.openThread(project.id, th.id, th.title)
  // Older threads stored only the status word itself as the step
  const step = th.stepText === t('Failed') || th.stepText === t('Stopped') ? null : th.stepText
  const items = (): MenuEntry[] => [
    { label: t('Open'), icon: <MessageCircle size={15} />, onSelect: open },
    { kind: 'separator' },
    { label: t('Delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => void confirmDeleteThread(th, s) }
  ]
  const ctx = useContextMenu(items, 200)
  // Questions show their whole text above the answers: nobody should answer a line that was cut off
  const asks = !!decision && decision.kind !== 'permission'
  // On another computer: threads are deleted there
  const menu = !project.device
  const shown = menuOpen || ctx.open
  return (
    <div
      ref={rowRef}
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open()}
      onContextMenu={menu ? ctx.onContextMenu : undefined}
      className={cx('group -mx-1.5 flex gap-2.5 rounded-lg px-1.5 py-1 transition-colors hover:bg-hover', shown && 'bg-hover')}
    >
      <StatusIcon status={th.status} />
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <span className="flex items-baseline gap-2">
          <span className={cx('min-w-0 truncate text-[14px]', th.status === 'needs_you' ? 'font-semibold' : 'font-normal')}>{th.title}</span>
          <ReasonBadge thread={th} />
          <span className={cx('label-mono ml-auto flex flex-none items-center gap-1.5 text-xs whitespace-nowrap text-faint', menu && (shown ? 'hidden' : 'group-hover:hidden'))}>
            {th.unread && <span className="h-[7px] w-[7px] rounded-full bg-accent" title={t('Unread')} />}
            {relTime(th.updatedAt)}
          </span>
          {menu && (
            <span className={cx('ml-auto flex-none self-center', shown ? 'flex' : 'hidden group-hover:flex')} onClick={(e) => e.stopPropagation()}>
              <MenuButton label={t('More options')} items={items} width={200} onOpenChange={setMenuOpen} className="flex h-5 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink">
                <MoreHorizontal size={15} />
              </MenuButton>
            </span>
          )}
        </span>
        {!asks && (
          <span className="truncate text-[13px] text-[#4A4945]">
            {th.status === 'failed' ? t('Failed') : th.status === 'stopped' ? t('Stopped') : null}
            {(th.status === 'failed' || th.status === 'stopped') && (decision?.question ?? step) ? ' · ' : ''}
            {decision?.question ?? step ?? (th.status === 'queued' ? t('Waiting to start') : '')}
          </span>
        )}
        {decision && (
          <span className="pt-1" onClick={(e) => (e.target as HTMLElement).closest('button, a') && e.stopPropagation()}>
            <DecisionCard decision={decision} compact onAnswered={onAnswered} />
          </span>
        )}
      </span>
      {ctx.element}
    </div>
  )
}

export function ThreadsTab() {
  const s = useStore()
  const { project, threads, threadsMissing, decisions, artifacts, reloadDecisions } = useProjectData()
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState<Record<StatusGroup, boolean>>({ needs: false, running: false, review: false, reminder: true, done: true })
  const [preview, setPreviewDialog] = useState<Artifact | null>(null)
  const openContent = useOpenContent()
  // In a project as a tab in the content panel, otherwise as a dialog
  const setPreview = (a: Artifact) => openContent({ kind: 'artifact', artifactId: a.id, title: a.title }) || setPreviewDialog(a)

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const g: Record<StatusGroup, Thread[]> = { needs: [], running: [], review: [], reminder: [], done: [] }
    for (const t of threads) {
      if (needle && !t.title.toLowerCase().includes(needle) && !(t.stepText ?? '').toLowerCase().includes(needle)) continue
      g[STATUS_GROUP[t.status] ?? 'running'].push(t)
    }
    for (const k of GROUP_ORDER) g[k].sort(newestFirst)
    return g
  }, [threads, q])
  // Don't reorder under the mouse (new activity only moves up when the mouse rests or leaves the list)
  const stable = useStableOrder(
    GROUP_ORDER.flatMap((k) => groups[k]),
    (t) => t.id,
    (t) => t.status === 'running' || t.status === 'queued'
  )
  const shownGroups = useMemo(() => {
    const g: Record<StatusGroup, Thread[]> = { needs: [], running: [], review: [], reminder: [], done: [] }
    for (const t of stable.ordered) g[STATUS_GROUP[t.status] ?? 'running'].push(t)
    return g
  }, [stable.ordered])

  const openDecisions = decisions.filter((d) => d.status === 'open')

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3 animate-fade-in">
      <label className="flex h-[34px] flex-none items-center gap-2 rounded-[9px] border border-line px-2.5 text-[13px] text-faint focus-within:border-[#D6D3CC]">
        <Search size={14} />
        <input aria-label={t('Search threads')} placeholder={t('Search threads')} value={q} onChange={(e) => setQ(e.target.value)} className="flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-faint" />
      </label>

      {artifacts.length > 0 && <ArtifactCarousel artifacts={artifacts} onOpen={setPreview} onShowAll={() => s.setRightTab('context', 'artifacts')} />}

      {threads.length === 0 && (
        <Empty title={threadsMissing ? t('Threads are not available yet') : t('No threads yet')}>
          {threadsMissing ? t('Once the thread service is running, they appear here.') : t('Ask the coordinator for a task or start a thread yourself with the plus above.')}
        </Empty>
      )}

      <div className="flex flex-col gap-4" {...stable.listProps}>
      {GROUP_ORDER.map((key) => {
        const list = shownGroups[key]
        if (list.length === 0) return null
        const isCollapsed = collapsed[key]
        return (
          <div key={key} className="flex flex-col gap-2.5">
            <button
              className={cx('flex items-center gap-1 self-start text-[13px] hover:text-ink', key === 'needs' ? 'text-[#A3561E]' : 'text-muted')}
              onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
            >
              {GROUP_LABELS[key]} · {list.length} {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </button>
            {!isCollapsed &&
              list.map((th) => {
                const td = openDecisions.filter((d) => d.threadId === th.id)
                return <ThreadRow key={th.id} thread={th} decision={td[0]} rowRef={stable.itemRef(th.id)} onAnswered={reloadDecisions} />
              })}
          </div>
        )
      })}
      </div>
      {preview && <ArtifactPreview artifact={preview} elsewhere={!!project.device} onClose={() => setPreviewDialog(null)} />}
    </div>
  )
}
