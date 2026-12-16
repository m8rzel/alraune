// Dialoge für Übernehmen, Verwerfen und Pull Request eines Threads. Jede Aktion nur nach ausdrücklicher Bestätigung.
import { useEffect, useState } from 'react'
import { AlertTriangle, Copy, GitMerge, GitPullRequest, Trash2 } from 'lucide-react'
import type { DiffFileSummary, GhStatus, MergeMode, MergePreview } from '@shared/api/review'
import type { Thread } from '@shared/types'
import { act, friendlyError, invoke } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, Field, inputCls, Modal, Spinner, textareaCls } from '../ui'

const STATUS_LETTER: Record<DiffFileSummary['status'], { l: string; cls: string; label: string }> = {
  added: { l: 'A', cls: 'text-ok', label: 'hinzugefügt' },
  modified: { l: 'M', cls: 'text-warn', label: 'geändert' },
  deleted: { l: 'D', cls: 'text-danger', label: 'gelöscht' },
  renamed: { l: 'R', cls: 'text-info', label: 'umbenannt' }
}

export function FileStatusMark({ status }: { status: DiffFileSummary['status'] }) {
  const s = STATUS_LETTER[status]
  return (
    <span title={s.label} className={cx('w-3 flex-none text-center font-mono text-[11px] font-semibold', s.cls)}>
      {s.l}
    </span>
  )
}

export function PlusMinus({ f }: { f: Pick<DiffFileSummary, 'additions' | 'deletions' | 'binary'> }) {
  if (f.binary) return <span className="flex-none text-[11px] text-faint">binär</span>
  return (
    <span className="flex flex-none gap-1.5 font-mono text-[11px] tabular-nums">
      <span className="text-ok">+{f.additions ?? 0}</span>
      <span className="text-danger">−{f.deletions ?? 0}</span>
    </span>
  )
}

export function FileRows({ files, max = 12 }: { files: DiffFileSummary[]; max?: number }) {
  const [all, setAll] = useState(false)
  const shown = all ? files : files.slice(0, max)
  return (
    <div className="flex flex-col rounded-lg border border-line-soft">
      {shown.map((f) => (
        <div key={f.path} className="flex items-center gap-2 border-b border-line-soft px-2.5 py-1 text-[12.5px] last:border-b-0">
          <FileStatusMark status={f.status} />
          <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
            {f.path}
          </span>
          <PlusMinus f={f} />
        </div>
      ))}
      {files.length > shown.length && (
        <button className="px-2.5 py-1 text-left text-xs text-muted hover:text-ink" onClick={() => setAll(true)}>
          + {files.length - shown.length} weitere
        </button>
      )}
    </div>
  )
}

function Problem({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-[13px] text-danger">
      <AlertTriangle size={14} className="mt-[2px] flex-none" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

export function MergeDialog({ thread, onClose, onDone }: { thread: Thread; onClose: () => void; onDone?: () => void }) {
  const [p, setP] = useState<MergePreview | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [mode, setMode] = useState<MergeMode>('squash')
  const [message, setMessage] = useState(thread.title)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ conflicts: string[]; message: string } | null>(null)

  const load = () => {
    setP(null)
    setErr(null)
    invoke('threads.mergePreview', thread.id)
      .then(setP)
      .catch((e) => setErr(friendlyError(e)))
  }
  useEffect(load, [thread.id])

  const submit = async () => {
    setBusy(true)
    const r = await act('threads.merge', thread.id, mode, message)
    setBusy(false)
    if (!r) return
    if (r.ok) {
      toast.success(r.message)
      onDone?.()
      onClose()
    } else setResult({ conflicts: r.conflicts, message: r.message })
  }

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <GitMerge size={15} /> Änderungen übernehmen
        </span>
      }
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!p?.ok || busy || !message.trim()} onClick={submit} data-testid="merge-confirm">
            {busy ? <Spinner /> : null} {mode === 'squash' ? 'Als ein Commit übernehmen' : 'Mit Merge-Commit übernehmen'}
          </Button>
        </>
      }
    >
      {!p && !err && (
        <div className="flex items-center gap-2 py-4 text-[13px] text-muted">
          <Spinner /> Prüfe Projektordner und Konflikte …
        </div>
      )}
      {err && <Problem>{err}</Problem>}
      {p && (
        <div className="flex flex-col gap-3 text-[13px]">
          <div className="text-text2">
            <span className="font-mono text-[12px] text-ink2">{p.branch}</span> → <span className="font-mono text-[12px] text-ink2">{p.targetBranch ?? '(kein Branch)'}</span> im Projektordner{' '}
            <span className="font-mono text-[12px] text-muted">{p.projectPath.replace(/^\/Users\/[^/]+/, '~')}</span>
          </div>
          {p.blocker && (
            <Problem>
              <div data-testid="merge-blocker">{p.blocker}</div>
              {p.dirtyFiles.length > 0 && <div className="mt-1 font-mono text-[11.5px]">{p.dirtyFiles.slice(0, 8).join(', ')}{p.dirtyFiles.length > 8 ? ' …' : ''}</div>}
              {p.conflicts.length > 0 && (
                <ul className="mt-1 list-disc pl-4 font-mono text-[11.5px]" data-testid="merge-conflicts">
                  {p.conflicts.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              )}
              <div className="mt-1 text-xs opacity-80">Projektordner und Thread bleiben unverändert.</div>
            </Problem>
          )}
          {result && (
            <Problem>
              {result.message}
              {result.conflicts.length > 0 && <div className="mt-1 font-mono text-[11.5px]">{result.conflicts.join(', ')}</div>}
            </Problem>
          )}
          {p.files.length > 0 && (
            <>
              <div className="text-muted">
                {p.files.length} {p.files.length === 1 ? 'Datei' : 'Dateien'} · {p.commits} {p.commits === 1 ? 'Commit' : 'Commits'} im Thread
                {p.worktreeUncommitted > 0 ? ` · ${p.worktreeUncommitted} uncommittete Datei(en) werden vorher im Thread-Branch committet` : ''}
              </div>
              <FileRows files={p.files} />
            </>
          )}
          {p.ok && (
            <>
              <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Art des Übernehmens">
                {(
                  [
                    ['squash', 'Squash', 'Alle Änderungen als ein neuer Commit im Projekt-Branch'],
                    ['merge', 'Merge', 'Merge-Commit, die Commits des Threads bleiben erhalten']
                  ] as const
                ).map(([k, label, desc]) => (
                  <label key={k} className={cx('flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2', mode === k ? 'border-line3 bg-raised' : 'border-line-soft')}>
                    <input type="radio" name="merge-mode" checked={mode === k} onChange={() => setMode(k)} className="mt-[3px] accent-[var(--c-accent)]" />
                    <span className="flex flex-col">
                      <span className="font-medium text-ink">{label}</span>
                      <span className="text-xs text-muted">{desc}</span>
                    </span>
                  </label>
                ))}
              </div>
              <Field label="Commit-Nachricht">
                <input className={inputCls} value={message} onChange={(e) => setMessage(e.target.value)} />
              </Field>
              <div className="text-xs text-muted">Kein Push, kein force. Konflikte werden vorher geprüft; bei einem Konflikt bleibt alles unverändert.</div>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}

export function DiscardDialog({ thread, onClose, onDone }: { thread: Thread; onClose: () => void; onDone?: () => void }) {
  const [busy, setBusy] = useState(false)
  const hasWorktree = !!thread.branch?.startsWith('leitstand/')
  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <Trash2 size={15} /> Thread verwerfen?
        </span>
      }
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            data-testid="discard-confirm"
            onClick={async () => {
              setBusy(true)
              try {
                await invoke('threads.discard', thread.id)
                toast.success('Thread verworfen')
                onDone?.()
                onClose()
              } catch (e) {
                toast.error(friendlyError(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? <Spinner /> : null} Verwerfen
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[13px] leading-normal text-text2">
        {hasWorktree ? (
          <>
            <p className="m-0">
              Der Worktree des Threads und der Branch <span className="font-mono text-[12px] text-ink2">{thread.branch}</span> werden gelöscht – auch Änderungen, die noch nicht committet sind.
            </p>
            <p className="m-0">Der Projektordner und andere Branches bleiben unberührt. Das lässt sich nicht rückgängig machen.</p>
          </>
        ) : (
          <p className="m-0">Der Thread hat keinen eigenen Worktree. Er wird nur als erledigt (verworfen) markiert; Dateien werden nicht angefasst.</p>
        )}
      </div>
    </Modal>
  )
}

export function PrDialog({ thread, onClose }: { thread: Thread; onClose: () => void }) {
  const [st, setSt] = useState<GhStatus | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState('')
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    invoke('threads.prStatus', thread.id)
      .then((s) => {
        setSt(s)
        setTitle(s.title)
        setBody(s.body)
        setBase(s.defaultBase ?? '')
      })
      .catch((e) => setErr(friendlyError(e)))
  }, [thread.id])

  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success('Befehl kopiert'))

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <GitPullRequest size={15} /> Pull Request erstellen
        </span>
      }
      onClose={onClose}
      width={580}
      footer={
        url ? (
          <Button variant="primary" onClick={onClose}>
            Fertig
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Abbrechen
            </Button>
            <Button
              variant="primary"
              data-testid="pr-confirm"
              disabled={!st?.available || busy || !title.trim() || !base}
              onClick={async () => {
                setBusy(true)
                const r = await act('threads.createPr', thread.id, { title, body, base })
                setBusy(false)
                if (r) {
                  setUrl(r.url ?? '')
                  toast.success(r.message)
                }
              }}
            >
              {busy ? <Spinner /> : null} Branch pushen und PR erstellen
            </Button>
          </>
        )
      }
    >
      {!st && !err && (
        <div className="flex items-center gap-2 py-4 text-[13px] text-muted">
          <Spinner /> Prüfe gh und Remote …
        </div>
      )}
      {err && <Problem>{err}</Problem>}
      {url !== null && (
        <div className="flex flex-col gap-2 text-[13px]" data-testid="pr-done">
          <span className="font-medium text-ok">Pull Request erstellt.</span>
          {url && <span className="selectable font-mono text-[12px] break-all text-ink2">{url}</span>}
        </div>
      )}
      {st && url === null && !st.available && (
        <div className="flex flex-col gap-2 text-[13px]">
          <Problem>{st.reason}</Problem>
          {st.loginCommand && (
            <div className="flex items-center gap-2 rounded-lg bg-raised2 px-3 py-2">
              <code className="flex-1 font-mono text-[12.5px] text-ink">{st.loginCommand}</code>
              <Button size="sm" onClick={() => copy(st.loginCommand!)}>
                <Copy size={13} /> Kopieren
              </Button>
            </div>
          )}
          {st.loginCommand && <span className="text-xs text-muted">Leitstand meldet sich nie selbst bei gh an. Führe den Befehl im Terminal aus und öffne den Dialog dann erneut.</span>}
        </div>
      )}
      {st && url === null && st.available && (
        <div className="flex flex-col gap-3 text-[13px]">
          <div className="text-text2">
            Pusht nur <span className="font-mono text-[12px] text-ink2">{thread.branch}</span> nach <span className="font-mono text-[12px] text-ink2">{st.remote}</span> ({st.remoteUrl}) und erstellt dort den Pull Request. Kein force.
          </div>
          <Field label="Titel">
            <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Beschreibung">
            <textarea className={cx(textareaCls, 'font-mono text-[12.5px]')} rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
          </Field>
          <Field label="Ziel-Branch">
            <select className={inputCls} value={base} onChange={(e) => setBase(e.target.value)}>
              {!st.bases.includes(base) && base && <option value={base}>{base}</option>}
              {st.bases.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </Modal>
  )
}
