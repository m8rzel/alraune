import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, CircleCheck, FolderOpen, Laptop, MessageSquare, Search } from 'lucide-react'
import type { HarnessId, RoutingResolution, Thread } from '@shared/types'
import { HARNESS_LABELS, TASK_KINDS, TASK_KIND_LABELS, THREAD_STATUS_LABELS } from '@shared/types'
import { act, invoke, onUiEvent, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx, PROJECT_COLORS } from '../lib/format'
import { toast } from '../lib/toast'
import { Button, Field, HarnessBadge, inputCls, Modal, ProgressRing, ProjectIcon, Spinner, textareaCls } from './ui'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from './HarnessLoginCard'
import { HarnessChoice, HarnessLogo } from './HarnessLogo'

export function NewProjectDialog({ onClose, initialPath }: { onClose: () => void; initialPath?: string }) {
  const s = useStore()
  const [name, setName] = useState(() => (initialPath ? (initialPath.split('/').filter(Boolean).pop() ?? '') : ''))
  const [path, setPath] = useState(initialPath ?? '')
  const [color, setColor] = useState(PROJECT_COLORS[s.projects.length % PROJECT_COLORS.length])
  const [busy, setBusy] = useState(false)

  const pick = async () => {
    const res = await act('projects.pickFolder')
    if (res) {
      setPath(res)
      if (!name) setName(res.split('/').filter(Boolean).pop() ?? '')
    }
  }
  const create = async () => {
    if (!name.trim() || !path.trim()) return
    setBusy(true)
    const p = await act('projects.create', { name: name.trim(), path: path.trim(), color })
    setBusy(false)
    if (p) {
      s.reloadProjects()
      onClose()
      setTimeout(() => s.openProject(p.id), 50)
      toast.success(`Projekt „${p.name}“ angelegt`)
    }
  }
  return (
    <Modal
      title="Neues Projekt"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!name.trim() || !path.trim() || busy} onClick={create}>
            {busy ? 'Lege an …' : 'Projekt anlegen'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <Field label="Name">
          <div className="flex items-center gap-2">
            <ProjectIcon name={name || 'Neu'} color={color} size={28} />
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. atelier" />
          </div>
        </Field>
        <Field label="Arbeitsordner" hint="Meist ein Git-Repo. Jeder Thread bekommt darin einen eigenen Worktree.">
          <div className="flex gap-2">
            <input className={cx(inputCls, 'font-mono text-[13px]')} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/…/Projekte/name" />
            <Button type="button" onClick={pick}>
              <FolderOpen size={14} /> Wählen
            </Button>
          </div>
        </Field>
        <Field label="Farbe">
          <div className="flex gap-2">
            {PROJECT_COLORS.map((c) => (
              <button
                type="button"
                key={c}
                aria-label={`Farbe ${c}`}
                onClick={() => setColor(c)}
                className={cx('h-6 w-6 rounded-md border-2 transition-transform hover:scale-110', c === color ? 'border-ink' : 'border-transparent')}
                style={{ background: `color-mix(in srgb, ${c} 22%, white)` }}
              >
                <span className="mx-auto block h-2 w-2 rounded-full" style={{ background: c }} />
              </button>
            ))}
          </div>
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const [q, setQ] = useState('')
  const [threads, setThreads] = useState<Thread[]>([])
  const [sel, setSel] = useState(0)

  useEffect(() => {
    let alive = true
    Promise.all(s.projects.map((p) => invoke('threads.list', p.id).catch(() => [] as Thread[]))).then((all) => {
      if (alive) setThreads(all.flat())
    })
    return () => {
      alive = false
    }
  }, [s.projects])

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const pr = s.projects
      .filter((p) => !needle || p.name.toLowerCase().includes(needle))
      .map((p) => ({ kind: 'project' as const, id: p.id, title: p.name, sub: p.path, project: p }))
    const th = threads
      .filter((t) => !needle || t.title.toLowerCase().includes(needle) || (t.stepText ?? '').toLowerCase().includes(needle))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 20)
      .map((t) => ({ kind: 'thread' as const, id: t.id, title: t.title, sub: s.projects.find((p) => p.id === t.projectId)?.name ?? '', thread: t }))
    return [...pr, ...th]
  }, [q, s.projects, threads])

  useEffect(() => setSel(0), [q])
  const open = (i: number) => {
    const r = results[i]
    if (!r) return
    onClose()
    if (r.kind === 'project') s.openProject(r.id)
    else s.openThread(r.thread.projectId, r.id, r.title)
  }

  return (
    <Modal title="Suchen" onClose={onClose} width={560}>
      <div className="flex flex-col gap-2 pt-1">
        <label className="flex h-10 items-center gap-2 rounded-[10px] border border-[#E3E1DB] px-3 focus-within:shadow-[0_0_0_3px_rgba(201,106,74,0.14)]">
          <Search size={15} className="text-faint" />
          <input
            className="flex-1 border-0 bg-transparent text-[15px] outline-none placeholder:text-faint"
            placeholder="Projekte und Threads durchsuchen"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((v) => Math.min(results.length - 1, v + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((v) => Math.max(0, v - 1))
              } else if (e.key === 'Enter') open(sel)
            }}
          />
        </label>
        <div className="flex max-h-[46vh] flex-col overflow-y-auto">
          {results.length === 0 && <div className="py-8 text-center text-[13px] text-muted">Nichts gefunden.</div>}
          {results.map((r, i) => (
            <button
              key={r.kind + r.id}
              onMouseEnter={() => setSel(i)}
              onClick={() => open(i)}
              className={cx('flex items-center gap-3 rounded-lg px-2.5 py-2 text-left', i === sel && 'bg-[#F3F1EC]')}
            >
              {r.kind === 'project' ? <ProjectIcon name={r.title} color={r.project.color} size={22} /> : <MessageSquare size={16} className="mx-[3px] text-faint" />}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[14px]">{r.title}</span>
                <span className="truncate text-xs text-muted">{r.kind === 'project' ? 'Projekt · ' + r.sub : 'Thread · ' + r.sub}</span>
              </span>
              {i === sel && <ArrowRight size={14} className="text-faint" />}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}

const PHASE_LABELS: Record<string, string> = {
  idle: 'Bereit',
  pausing: 'Threads halten an',
  packing: 'Arbeitsstand wird gepackt',
  transferring: 'Wird übertragen',
  importing: 'Zielgerät spielt ein',
  resuming: 'Threads laufen weiter',
  done: 'Fertig',
  failed: 'Fehlgeschlagen'
}

export function HandoffDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const project = s.projects.find((p) => p.id === projectId)
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const threads = useApi('threads.list', [projectId], (e) => e.type === 'thread.updated')
  const moving = (threads.data ?? []).filter((t) => t.status !== 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const [target, setTarget] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ phase: string; percent: number; detail?: string } | null>(null)

  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type === 'handoff.progress' && e.projectId === projectId) setProgress({ phase: e.phase, percent: e.percent, detail: e.detail })
      }),
    [projectId]
  )
  const rank = (d: { online: boolean; leitstandRunning: boolean }) => (d.online && d.leitstandRunning ? 0 : d.online ? 1 : 2)
  const others = (devices.data ?? []).filter((d) => !d.isSelf).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const start = async () => {
    if (!target) return
    setProgress({ phase: 'pausing', percent: 0 })
    const ok = await act('handoff.start', projectId, target)
    if (ok === undefined) setProgress(null)
  }
  const running = progress && progress.phase !== 'failed' && progress.phase !== 'done'

  return (
    <Modal
      title="Auf anderem Gerät weitermachen"
      onClose={onClose}
      width={520}
      footer={
        progress?.phase === 'done' ? (
          <Button variant="primary" onClick={onClose}>
            Schließen
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {running ? 'Im Hintergrund weiter' : 'Abbrechen'}
            </Button>
            <Button variant="primary" disabled={!target || !!running} onClick={start}>
              Umziehen
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <p className="m-0 text-[13px] leading-normal text-muted">
          Laufende Threads halten an einem sicheren Punkt an. Chat, Threads, Memory und die Arbeitsordner von {project?.name ?? 'diesem Projekt'} ziehen über dein Tailnet um und laufen dort weiter.
        </p>
        {moving.length > 0 && (
          <div className="flex flex-col gap-1 rounded-xl border border-line px-3 py-2.5">
            <span className="text-xs text-muted">Zieht mit um · {moving.length} {moving.length === 1 ? 'Thread' : 'Threads'}</span>
            {moving.slice(0, 5).map((t) => (
              <span key={t.id} className="flex items-center gap-2 text-[13px]">
                <HarnessLogo harness={t.harness} size={18} />
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                <span className="text-xs text-muted">{THREAD_STATUS_LABELS[t.status]}</span>
              </span>
            ))}
            {moving.length > 5 && <span className="text-xs text-faint">und {moving.length - 5} weitere</span>}
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium">Geräte</span>
          <button className="text-xs text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => void act('devices.refresh').then(() => devices.reload())}>
            Neu suchen
          </button>
        </div>
        {devices.loading && !devices.data && (
          <div className="flex items-center gap-2 py-4 text-[13px] text-muted">
            <Spinner /> Suche Geräte …
          </div>
        )}
        {devices.missing && <div className="rounded-xl border border-dashed border-[#D6D3CC] p-4 text-center text-[13px] text-muted">Der Gerätewechsel ist noch nicht verfügbar.</div>}
        {devices.data && others.length === 0 && (
          <div className="rounded-xl border border-dashed border-[#D6D3CC] p-4 text-center text-[13px] leading-normal text-muted">
            Keine anderen Geräte gefunden. Leitstand und Tailscale müssen auf dem Zielgerät laufen.
          </div>
        )}
        <div className="flex flex-col gap-2">
          {others.map((d) => {
            const ok = d.online && d.leitstandRunning
            return (
              <button
                key={d.id}
                disabled={!ok || !!running}
                onClick={() => setTarget(d.id)}
                className={cx(
                  'flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:opacity-55',
                  target === d.id ? 'border-ink' : 'border-line hover:border-[#DEDBD4]'
                )}
              >
                <Laptop size={18} strokeWidth={1.6} className="text-[#4A4945]" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[14px] font-medium">{d.name}</span>
                  <span className="truncate text-xs text-muted">{[d.hostname, d.tailscaleIp, d.os].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="flex items-center gap-1.5 text-xs" style={{ color: ok ? '#2E7D57' : '#8A8985' }}>
                  <span className="h-[7px] w-[7px] rounded-full" style={{ background: ok ? '#2E7D57' : d.online ? '#D97706' : '#C9C7C1' }} />
                  {ok ? 'Leitstand läuft' : d.online ? 'Online, Leitstand aus' : 'Offline'}
                </span>
              </button>
            )
          })}
        </div>
        {progress && (
          <div className="flex flex-col gap-2 rounded-xl bg-[#F5F4F0] p-3.5">
            <div className="flex items-center gap-2 text-[13px]">
              {progress.phase === 'done' ? <CircleCheck size={16} className="text-[#2E7D57]" /> : <ProgressRing value={progress.percent / 100} spin={progress.percent === 0} />}
              <span className="font-medium">{PHASE_LABELS[progress.phase] ?? progress.phase}</span>
              <span className="ml-auto text-muted">{Math.round(progress.percent)} %</span>
            </div>
            <div className="h-[5px] rounded-full bg-[#E6E3DC]">
              <div className="h-[5px] rounded-full bg-accent transition-[width] duration-300" style={{ width: `${progress.percent}%`, background: progress.phase === 'failed' ? '#C0392B' : undefined }} />
            </div>
            {progress.detail && <span className="text-xs text-muted">{progress.detail}</span>}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function NewThreadDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const loginHints = useLoginHints()
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [h, setH] = useState<HarnessId | ''>('')
  const [taskKind, setTaskKind] = useState('')
  const [preview, setPreview] = useState<RoutingResolution | null>(null)
  const [previewErr, setPreviewErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (h || prompt.trim().length < 6) {
      setPreview(null)
      return
    }
    const t = setTimeout(() => {
      invoke('routing.preview', projectId, prompt, taskKind || undefined)
        .then((r) => {
          setPreview(r)
          setPreviewErr(null)
        })
        .catch(() => {
          setPreview(null)
          setPreviewErr('Der Router ist noch nicht verfügbar, der Koordinator entscheidet beim Start.')
        })
    }, 350)
    return () => clearTimeout(t)
  }, [prompt, h, taskKind, projectId])

  const start = async () => {
    if (!prompt.trim()) return
    setBusy(true)
    const t = await act('threads.start', {
      projectId,
      title: title.trim() || prompt.trim().split('\n')[0].slice(0, 60),
      prompt: prompt.trim(),
      harness: h || undefined,
      taskKind: taskKind || undefined
    })
    setBusy(false)
    if (t) {
      onClose()
      s.openThread(projectId, t.id, t.title)
    }
  }

  // Gewählte Harness ohne Login: Karte mit Befehl, Start erst nach erkanntem Login
  const loginHint = h ? (loginHints.data ?? []).find((x) => x.harness === h) : undefined
  const blockedByLogin = !!loginHint && !loginHint.optional
  useLoginRecheck(loginHint ? [loginHint.harness] : [])
  return (
    <Modal
      title="Neuer Thread"
      onClose={onClose}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!prompt.trim() || busy || blockedByLogin} onClick={start}>
            {busy ? 'Startet …' : 'Thread starten'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <Field label="Titel">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Kurz und eindeutig, z. B. Rechnungsexport fixen" />
        </Field>
        <Field label="Auftrag">
          <textarea
            className={textareaCls}
            rows={5}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void start()
            }}
            placeholder="Was soll erledigt werden? Der Thread bekommt Projekt-Anweisungen, Zielbild und Memory automatisch dazu."
          />
        </Field>
        <Field label="Harness">
          <HarnessChoice value={h} onChange={(v) => setH(v as HarnessId | '')} list={harness.data} autoLabel="Router entscheidet" />
        </Field>
        <div className="flex gap-3">
          <Field label="Aufgabenart">
            <select className={inputCls} value={taskKind} onChange={(e) => setTaskKind(e.target.value)}>
              <option value="">Automatisch erkennen</option>
              {TASK_KINDS.map((k) => (
                <option key={k} value={k}>
                  {TASK_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {loginHint && <HarnessLoginCard hint={loginHint} compact />}
        {!h && (preview || previewErr) && (
          <div className="flex items-start gap-2 rounded-lg bg-hover px-3 py-2 text-xs leading-normal text-text2">
            {preview ? (
              <>
                <HarnessBadge harness={preview.harness} />
                <span>{preview.reason}</span>
              </>
            ) : (
              <span className="text-muted">{previewErr}</span>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
