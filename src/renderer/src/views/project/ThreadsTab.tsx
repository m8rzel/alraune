import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Search } from 'lucide-react'
import type { Artifact, Thread } from '@shared/types'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { useOpenContent } from '../../lib/contentTabs'
import { DecisionCard } from '../../components/DecisionCard'
import { Empty, HarnessBadge, StatusIcon } from '../../components/ui'
import { invoke, useApi } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { useStore } from '../../lib/store'
import { useStableOrder } from '../../lib/stableOrder'
import { cx, GROUP_LABELS, relTime, STATUS_GROUP, type StatusGroup } from '../../lib/format'
import { useProjectData } from './ProjectData'
import { ArtifactThumbnail } from '../../components/hub/ArtifactThumbnail'
import { t } from '@shared/i18n'

const GROUP_ORDER: StatusGroup[] = ['needs', 'running', 'review', 'reminder', 'done']
const reasonCache = new Map<string, string>()

/** Harness-Abzeichen, das beim Darüberfahren die Routing-Begründung lädt. */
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

export function ThreadsTab() {
  const s = useStore()
  const { project, threads, threadsMissing, decisions, artifacts, reloadDecisions } = useProjectData()
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState<Record<StatusGroup, boolean>>({ needs: false, running: false, review: false, reminder: true, done: true })
  const [artOpen, setArtOpen] = useState(true)
  const [preview, setPreviewDialog] = useState<Artifact | null>(null)
  const openContent = useOpenContent()
  // Im Projekt als Tab im Inhalts-Panel, sonst als Dialog
  const setPreview = (a: Artifact) => openContent({ kind: 'artifact', artifactId: a.id, title: a.title }) || setPreviewDialog(a)

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const g: Record<StatusGroup, Thread[]> = { needs: [], running: [], review: [], reminder: [], done: [] }
    for (const t of threads) {
      if (needle && !t.title.toLowerCase().includes(needle) && !(t.stepText ?? '').toLowerCase().includes(needle)) continue
      g[STATUS_GROUP[t.status] ?? 'running'].push(t)
    }
    for (const k of GROUP_ORDER) g[k].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return g
  }, [threads, q])
  // Nicht unter der Maus umsortieren (neue Aktivität rückt erst nach, wenn die Maus ruht oder die Liste verlässt)
  const stable = useStableOrder(
    GROUP_ORDER.flatMap((k) => groups[k]),
    (t) => t.id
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

      {artifacts.length > 0 && (
        <div className="flex flex-col gap-2">
          <button className="flex items-center gap-1 self-start text-[13px] text-muted hover:text-ink" onClick={() => setArtOpen((v) => !v)}>
            {t('Artifacts')} {artOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          {artOpen && (
            <div className="flex items-stretch gap-2">
              {artifacts.slice(0, 2).map((a) => (
                <button
                  key={a.id}
                  onClick={() => setPreview(a)}
                  title={a.title}
                  className="flex h-[84px] min-w-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-line bg-raised text-left transition-colors hover:border-line3"
                >
                  {/* Kachel in der bisherigen Größe: Miniatur füllt den oberen Teil, darunter Titel und Alter in einer Zeile */}
                  <ArtifactThumbnail id={a.id} version={a.version} kind={a.kind} label={KIND_TINT[a.kind].label} className="min-h-0 w-full flex-1 border-b border-line" />
                  <span className="flex items-baseline gap-1 px-2 py-1 text-xs">
                    <span className="min-w-0 truncate text-ink">{a.title}</span>
                    <span className="ml-auto flex-none pl-1 text-[11px] text-faint">{relTime(a.createdAt)}</span>
                  </span>
                </button>
              ))}
              <button className="flex h-[84px] flex-1 items-center justify-center rounded-[10px] border border-line text-[13px] text-text2 hover:bg-hover" onClick={() => s.go('library')}>
                {t('Show all')}
              </button>
            </div>
          )}
        </div>
      )}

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
                return (
                  <div
                    key={th.id}
                    ref={stable.itemRef(th.id)}
                    role="button"
                    tabIndex={0}
                    onClick={() => s.openThread(project.id, th.id, th.title)}
                    onKeyDown={(e) => e.key === 'Enter' && s.openThread(project.id, th.id, th.title)}
                    className="-mx-1.5 flex gap-2.5 rounded-lg px-1.5 py-1 transition-colors hover:bg-hover"
                  >
                    <StatusIcon status={th.status} />
                    <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                      <span className="flex items-baseline gap-2">
                        <span className={cx('min-w-0 truncate text-[14px]', th.unread ? 'font-semibold' : 'font-medium')}>{th.title}</span>
                        <ReasonBadge thread={th} />
                        <span className="label-mono ml-auto flex flex-none items-center gap-1.5 text-xs whitespace-nowrap text-faint">
                          {th.unread && <span className="h-[7px] w-[7px] rounded-full bg-accent" title={t('Unread')} />}
                          {relTime(th.updatedAt)}
                        </span>
                      </span>
                      <span className="truncate text-[13px] text-[#4A4945]">
                        {th.status === 'failed' ? t('Failed') : th.status === 'stopped' ? t('Stopped') : null}
                        {(th.status === 'failed' || th.status === 'stopped') && th.stepText ? ' · ' : ''}
                        {td[0]?.question ?? th.stepText ?? (th.status === 'queued' ? t('Waiting to start') : '')}
                      </span>
                      {td[0] && (
                        <span className="pt-1" onClick={(e) => e.stopPropagation()}>
                          <DecisionCard decision={td[0]} compact onAnswered={reloadDecisions} />
                        </span>
                      )}
                    </span>
                  </div>
                )
              })}
          </div>
        )
      })}
      </div>
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreviewDialog(null)} />}
    </div>
  )
}
