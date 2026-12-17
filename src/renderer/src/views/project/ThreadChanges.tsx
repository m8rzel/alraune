// Tab „Änderungen“ der Thread-Ansicht: Dateiliste und Unified-Diff je Datei (Thread-Branch inkl. uncommitteter
// Änderungen gegenüber dem Basis-Commit), dazu Übernehmen, Verwerfen und Pull Request.
import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, GitMerge, RefreshCw, Trash2 } from 'lucide-react'
import type { DiffFileSummary, ThreadDiff, ThreadFileDiff } from '@shared/api/review'
import type { Thread } from '@shared/types'
import { BrandSvg } from '../../components/HarnessLogo'
import { Button, Empty, Spinner } from '../../components/ui'
import { DiscardDialog, FileStatusMark, MergeDialog, PlusMinus, PrDialog } from '../../components/review/ReviewDialogs'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { cx, relTime } from '../../lib/format'
import { toast } from '../../lib/toast'

const PAGE = 400

// Wunsch-Tab beim Öffnen eines Threads (z. B. aus der Zusammenfassungskarte „Änderungen ansehen“)
const pendingTab = new Map<string, 'changes'>()
export const THREAD_TAB_EVENT = 'leitstand:thread-tab'
export function requestThreadTab(threadId: string, tab: 'changes'): void {
  pendingTab.set(threadId, tab)
  window.dispatchEvent(new CustomEvent(THREAD_TAB_EVENT, { detail: { threadId, tab } }))
}
export function takeThreadTab(threadId: string): 'changes' | null {
  const t = pendingTab.get(threadId) ?? null
  pendingTab.delete(threadId)
  return t
}

function FileDiffBody({ threadId, file }: { threadId: string; file: DiffFileSummary }) {
  const [limit, setLimit] = useState(PAGE)
  const [d, setD] = useState<ThreadFileDiff | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    invoke('threads.diffFile', threadId, file.path, limit)
      .then((r) => alive && (setD(r), setErr(null)))
      .catch((e) => alive && setErr(friendlyError(e)))
    return () => {
      alive = false
    }
  }, [threadId, file.path, limit])
  if (err) return <div className="px-3 py-2 text-xs text-danger">{err}</div>
  if (!d)
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted">
        <Spinner size={12} /> Lade Diff …
      </div>
    )
  if (d.binary || file.binary) return <div className="px-3 py-2 text-xs text-muted">Binärdatei – keine Textansicht.</div>
  if (d.lines.length === 0) return <div className="px-3 py-2 text-xs text-muted">Keine Textänderungen (nur Umbenennung oder Rechte).</div>
  return (
    <div className="overflow-x-auto">
      <table className="selectable w-full border-collapse font-mono text-[11.5px] leading-[1.55]">
        <tbody>
          {d.lines.map((l, i) =>
            l.kind === 'hunk' ? (
              <tr key={i} className="bg-raised2 text-muted">
                <td colSpan={3} className="px-3 py-0.5 whitespace-pre">
                  {l.text}
                </td>
              </tr>
            ) : (
              <tr
                key={i}
                className={cx(
                  l.kind === 'add' && 'bg-[rgba(46,125,87,0.09)] dark:bg-[rgba(124,195,154,0.12)]',
                  l.kind === 'del' && 'bg-[rgba(163,58,49,0.08)] dark:bg-[rgba(229,134,122,0.12)]'
                )}
              >
                <td className="w-[1%] border-r border-line-soft px-2 text-right whitespace-nowrap text-faint select-none">{l.oldNo ?? ''}</td>
                <td className="w-[1%] border-r border-line-soft px-2 text-right whitespace-nowrap text-faint select-none">{l.newNo ?? ''}</td>
                <td className={cx('px-2 whitespace-pre', l.kind === 'meta' ? 'text-faint italic' : 'text-ink2')}>
                  <span className={cx('inline-block w-3 select-none', l.kind === 'add' ? 'text-ok' : l.kind === 'del' ? 'text-danger' : 'text-faint')}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                  {l.text}
                </td>
              </tr>
            )
          )}
        </tbody>
      </table>
      {d.truncated && (
        <div className="flex items-center gap-2 border-t border-line-soft px-3 py-1.5 text-xs text-muted">
          Gekürzt: {d.lines.length} von {d.totalLines} Zeilen.
          <button className="font-medium text-ink hover:underline" onClick={() => setLimit((n) => n + 2000)}>
            Mehr laden
          </button>
        </div>
      )}
    </div>
  )
}

function FileBlock({ threadId, file, defaultOpen }: { threadId: string; file: DiffFileSummary; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="overflow-hidden rounded-[10px] border border-line">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 bg-raised px-3 py-1.5 text-left hover:bg-hover">
        {open ? <ChevronDown size={13} className="flex-none text-muted" /> : <ChevronRight size={13} className="flex-none text-muted" />}
        <FileStatusMark status={file.status} />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          {file.oldPath ? <span className="text-muted">{file.oldPath} → </span> : null}
          {file.path}
        </span>
        <PlusMinus f={file} />
      </button>
      {open && (
        <div className="border-t border-line-soft bg-surface">
          <FileDiffBody threadId={threadId} file={file} />
        </div>
      )}
    </div>
  )
}

function OutcomeBanner({ d }: { d: ThreadDiff }) {
  const o = d.outcome
  if (!o) return null
  const text = o.kind === 'merged' ? `Übernommen in ${o.detail ?? 'den Projekt-Branch'}` : o.kind === 'discarded' ? 'Verworfen' : `Pull Request erstellt${o.detail ? `: ${o.detail}` : ''}`
  return (
    <div className="rounded-lg border border-line-soft bg-raised px-3 py-1.5 text-xs text-text2" data-testid="thread-outcome">
      {text} · {relTime(o.at)}
    </div>
  )
}

export function ThreadChanges({ thread }: { thread: Thread }) {
  const diff = useApi('threads.diff', [thread.id], (e) => e.type === 'thread.updated' && e.threadId === thread.id)
  const gh = useApi('threads.prStatus', diff.data?.available ? [thread.id] : null)
  const [dialog, setDialog] = useState<'merge' | 'discard' | 'pr' | null>(null)
  const d = diff.data
  const running = thread.status === 'running' || thread.status === 'queued'
  const discarded = d?.outcome?.kind === 'discarded'

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="primary" disabled={!d?.available || !d.files.length || running} title={running ? 'Der Thread arbeitet noch' : undefined} onClick={() => setDialog('merge')}>
        <GitMerge size={13} /> Übernehmen
      </Button>
      {gh.data?.available && (
        <Button size="sm" disabled={!d?.files.length || running} onClick={() => setDialog('pr')}>
          <BrandSvg id="github" size={13} className="fill-current" /> Pull Request erstellen
        </Button>
      )}
      {gh.data?.unsupported && (
        <span title={gh.data.reason ?? undefined}>
          <Button size="sm" disabled>
            <BrandSvg id="github" size={13} className="fill-current" /> Pull Request
          </Button>
        </span>
      )}
      <Button size="sm" variant="danger" disabled={running || discarded} onClick={() => setDialog('discard')}>
        <Trash2 size={13} /> Verwerfen
      </Button>
      <button aria-label="Neu laden" title="Neu laden" className="ml-auto flex h-[30px] w-[30px] items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-ink" onClick={() => (diff.reload(), gh.reload())}>
        <RefreshCw size={13} className={diff.loading ? 'animate-spin' : undefined} />
      </button>
    </div>
  )

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="thread-changes">
      <div className="flex flex-col gap-3 px-[18px] py-[14px]">
        {!d && !diff.error && (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <Spinner /> Lade Änderungen …
          </div>
        )}
        {diff.error && !d && <Empty title="Änderungen nicht lesbar">{diff.error}</Empty>}
        {d && (
          <>
            <OutcomeBanner d={d} />
            {!d.available ? (
              <>
                <Empty title="Keine Diff-Ansicht">{d.reason}</Empty>
                {!discarded && (
                  <div className="flex justify-end">
                    <Button size="sm" variant="danger" disabled={running} onClick={() => setDialog('discard')}>
                      <Trash2 size={13} /> Verwerfen
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-text2">
                  <span className="font-medium text-ink">
                    {d.files.length} {d.files.length === 1 ? 'Datei' : 'Dateien'}
                  </span>
                  <span className="font-mono text-[11.5px] text-ok">+{d.additions}</span>
                  <span className="font-mono text-[11.5px] text-danger">−{d.deletions}</span>
                  <span className="text-faint">·</span>
                  <span className="font-mono text-[11.5px]">
                    {d.branch} → {d.targetBranch ?? '?'}
                  </span>
                  <span className="text-faint">·</span>
                  <span>
                    {d.commits} {d.commits === 1 ? 'Commit' : 'Commits'}
                    {d.uncommitted ? `, ${d.uncommitted} uncommittet` : ''}
                  </span>
                  <span className="text-faint" title={d.base ?? undefined}>
                    · Basis {d.base?.slice(0, 8)}
                  </span>
                  {d.location && <span className="text-faint">· am Ziel {d.location.replace(/^ssh:/, '')}</span>}
                </div>
                {actions}
                {gh.data?.unsupported && gh.data.reason && <div className="rounded-lg bg-raised2 px-3 py-1.5 text-xs text-muted">{gh.data.reason}</div>}
                {gh.data && !gh.data.available && gh.data.loginCommand && (
                  <div className="flex items-center gap-2 rounded-lg bg-raised2 px-3 py-1.5 text-xs text-muted">
                    <span className="flex-1">Für Pull Requests: gh ist nicht angemeldet. Im Terminal ausführen:</span>
                    <code className="font-mono text-[11.5px] text-ink">{gh.data.loginCommand}</code>
                    <button
                      aria-label="Befehl kopieren"
                      className="rounded p-1 hover:bg-hover hover:text-ink"
                      onClick={() => void navigator.clipboard.writeText(gh.data!.loginCommand!).then(() => toast.success('Befehl kopiert'))}
                    >
                      <Copy size={12} />
                    </button>
                  </div>
                )}
                {d.files.length === 0 ? (
                  <Empty title="Keine Änderungen">Der Thread hat gegenüber dem Basis-Commit nichts geändert.</Empty>
                ) : (
                  d.files.map((f, i) => <FileBlock key={f.path} threadId={thread.id} file={f} defaultOpen={i < 3 && !f.binary} />)
                )}
              </>
            )}
          </>
        )}
      </div>
      {dialog === 'merge' && <MergeDialog thread={thread} onClose={() => setDialog(null)} onDone={diff.reload} />}
      {dialog === 'discard' && <DiscardDialog thread={thread} onClose={() => setDialog(null)} onDone={diff.reload} />}
      {dialog === 'pr' && <PrDialog thread={thread} onClose={() => (setDialog(null), diff.reload())} />}
    </div>
  )
}
