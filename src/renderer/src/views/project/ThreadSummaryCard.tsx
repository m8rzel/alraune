// Zusammenfassungskarte im Projekt-Chat, wenn ein Thread fertig ist (Review bereit): Kurzfazit aus der letzten
// Antwort des Threads (kein zusätzlicher Modellaufruf), geänderte Dateien, Kosten und die nächsten Schritte.
import { useState } from 'react'
import { CircleCheck, FileDiff, GitMerge, Trash2 } from 'lucide-react'
import type { Message } from '@shared/types'
import { Markdown } from '../../components/Markdown'
import { costShort, costTitle } from '../../components/review/cost'
import { DiscardDialog, FileRows, MergeDialog } from '../../components/review/ReviewDialogs'
import { Button, HarnessBadge } from '../../components/ui'
import { useApi } from '../../lib/api'
import { relTime } from '../../lib/format'
import { useStore } from '../../lib/store'
import { useProjectData } from './ProjectData'
import { requestThreadTab } from './ThreadChanges'
import { plainTitle, stripFinishedHead } from '@shared/notice-text'
import { t, tn } from '@shared/i18n'

const SUMMARY_MAX = 420

/** Kurzfazit: Text der Fertig-Meldung ohne die Kopfzeile, auf ein paar Sätze gekürzt. */
export function shortSummary(content: string): string {
  const body = stripFinishedHead(content)
  if (body.length <= SUMMARY_MAX) return body
  const cut = body.slice(0, SUMMARY_MAX)
  const at = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '))
  return (at > 160 ? cut.slice(0, at + 1) : cut).trimEnd() + ' …'
}

export function ThreadSummaryCard({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const tid = typeof m.meta.threadId === 'string' ? m.meta.threadId : ''
  const th = threads.find((x) => x.id === tid)
  const reload = (e: { type: string; threadId?: string | null }) => e.type === 'thread.updated' && e.threadId === tid
  const diff = useApi('threads.diff', tid ? [tid] : null, reload)
  const cost = useApi('threads.costs', tid ? [tid] : null, reload)
  const [dialog, setDialog] = useState<'merge' | 'discard' | null>(null)
  const [full, setFull] = useState(false)
  const title = th?.title ?? (typeof m.meta.threadTitle === 'string' ? m.meta.threadTitle : 'Thread')
  const summary = shortSummary(m.content)
  const fullBody = stripFinishedHead(m.content)
  const d = diff.data
  const outcome = d?.outcome
  const running = th?.status === 'running' || th?.status === 'queued'

  const openChanges = () => {
    if (!th) return
    requestThreadTab(th.id, 'changes')
    s.openThread(project.id, th.id, th.title)
  }

  return (
    <div className="flex max-w-[600px] flex-col gap-3 rounded-xl border border-line bg-raised p-3.5" data-testid="thread-summary-card">
      <div className="flex items-center gap-2">
        <CircleCheck size={16} className="flex-none text-ok" />
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{t('“{title}” is done', { title: plainTitle(title) })}</span>
        {th && <HarnessBadge harness={th.harness} />}
      </div>
      {summary && (
        <div className="text-[13.5px] leading-normal text-ink2">
          <Markdown text={full ? fullBody : summary} linkTitles />
          {fullBody.length > summary.length && (
            <button className="mt-1 text-xs text-muted hover:text-ink" onClick={() => setFull((v) => !v)}>
              {full ? t('Less') : t('Full answer')}
            </button>
          )}
        </div>
      )}
      {d?.available && d.files.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">
            {tn(d.files.length, '{count} file changed', '{count} files changed')} · <span className="font-mono text-ok">+{d.additions}</span> <span className="font-mono text-danger">−{d.deletions}</span>
          </span>
          <FileRows files={d.files} max={5} />
        </div>
      )}
      {d && !d.available && !outcome && <span className="text-xs text-muted">{d.reason}</span>}
      {d?.available && d.files.length === 0 && <span className="text-xs text-muted">{t('No file changes.')}</span>}
      <span className="text-xs text-muted tabular-nums" title={costTitle(cost.data)} data-testid="summary-cost">
        {t('Cost: {cost}', { cost: costShort(cost.data) ?? t('unknown') })}
      </span>
      {outcome ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-text2">
            {outcome.kind === 'merged' ? (outcome.detail ? t('Merged into {branch}', { branch: outcome.detail }) : t('Merged into the project branch')) : outcome.kind === 'discarded' ? t('Discarded') : t('Pull request created')} · {relTime(outcome.at)}
          </span>
          {outcome.kind !== 'discarded' && (
            <Button size="sm" className="ml-auto" disabled={!th} onClick={openChanges}>
              <FileDiff size={13} /> {t('View changes')}
            </Button>
          )}
        </div>
      ) : d?.available && !d.files.length && !d.commits && !d.uncommitted ? null : (
        // Nur gelesen: nichts anzusehen, zu übernehmen oder zu verwerfen
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!th} onClick={openChanges}>
            <FileDiff size={13} /> {t('View changes')}
          </Button>
          <Button size="sm" variant="primary" disabled={!th || !d?.available || !d.files.length || running} onClick={() => setDialog('merge')}>
            <GitMerge size={13} /> {t('Merge')}
          </Button>
          <Button size="sm" variant="danger" disabled={!th || running} onClick={() => setDialog('discard')}>
            <Trash2 size={13} /> {t('Discard')}
          </Button>
        </div>
      )}
      {dialog === 'merge' && th && <MergeDialog thread={th} onClose={() => setDialog(null)} onDone={diff.reload} />}
      {dialog === 'discard' && th && <DiscardDialog thread={th} onClose={() => setDialog(null)} onDone={diff.reload} />}
    </div>
  )
}
