import { useEffect, useRef, useState } from 'react'
import { CircleCheck, FolderOpen, Laptop } from 'lucide-react'
import type { HarnessId, Project, RoutingResolution, Thread } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID, TASK_KINDS, TASK_KIND_LABELS, THREAD_STATUS_LABELS } from '@shared/types'
import { act, invoke, onUiEvent, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx, PROJECT_COLORS } from '../lib/format'
import { toast } from '../lib/toast'
import { Button, Field, HarnessBadge, inputCls, Modal, ProgressRing, ProjectIcon, Spinner, textareaCls } from './ui'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from './HarnessLoginCard'
import { BrandSvg, HarnessLogo } from './HarnessLogo'
import { HarnessModelEffortFields, type HarnessModelEffortValue } from './HarnessModelEffortFields'
import { Checkbox, Select } from './controls'
import { RepoPicker } from './github/RepoPicker'
import { PRODUCT_NAME } from '@shared/brand'

export function NewProjectDialog({ onClose, initialPath }: { onClose: () => void; initialPath?: string }) {
  const s = useStore()
  const [mode, setMode] = useState<'folder' | 'github'>('folder')
  const [name, setName] = useState(() => (initialPath ? (initialPath.split('/').filter(Boolean).pop() ?? '') : ''))
  const [path, setPath] = useState(initialPath ?? '')
  const [color, setColor] = useState(PROJECT_COLORS[s.projects.length % PROJECT_COLORS.length])
  const [busy, setBusy] = useState(false)
  // Von GitHub: Repo wählen, Zielordner (Vorschlag aus vorhandenen Projekten), klonen → Projekt
  const [repo, setRepo] = useState<string | null>(null)
  const defaultDir = useApi('github.defaultCloneDir', mode === 'github' ? [] : null)
  const [parent, setParent] = useState<string | null>(null)
  const cloneDir = parent ?? defaultDir.data ?? ''

  const pick = async () => {
    const res = await act('projects.pickFolder')
    if (res) {
      setPath(res)
      if (!name) setName(res.split('/').filter(Boolean).pop() ?? '')
    }
  }
  const opened = (p: Project) => {
    s.reloadProjects()
    onClose()
    setTimeout(() => s.openProject(p.id), 50)
    toast.success(`Projekt „${p.name}“ angelegt`)
  }
  const create = async () => {
    if (!name.trim() || !path.trim()) return
    setBusy(true)
    const p = await act('projects.create', { name: name.trim(), path: path.trim(), color })
    setBusy(false)
    if (p) opened(p)
  }
  const clone = async () => {
    if (!repo || !cloneDir) return
    setBusy(true)
    const p = await act('github.clone', repo, cloneDir, color)
    setBusy(false)
    if (p) opened(p)
  }
  const canSubmit = mode === 'folder' ? !!name.trim() && !!path.trim() : !!repo && !!cloneDir
  return (
    <Modal
      title="Neues Projekt"
      onClose={onClose}
      width={mode === 'github' ? 620 : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!canSubmit || busy} onClick={mode === 'folder' ? create : clone}>
            {busy ? (mode === 'github' ? 'Klone …' : 'Lege an …') : mode === 'github' ? 'Klonen und anlegen' : 'Projekt anlegen'}
          </Button>
        </>
      }
    >
      <div className="flex gap-4 border-b border-line-soft" role="tablist">
        {(['folder', 'github'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={cx('-mb-px flex items-center gap-1.5 border-b-2 py-2 text-[13px]', mode === k ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink')}>
            {k === 'folder' ? <FolderOpen size={14} /> : <BrandSvg id="github" size={14} />}
            {k === 'folder' ? 'Ordner auf diesem Mac' : 'Von GitHub'}
          </button>
        ))}
      </div>
      {mode === 'github' ? (
        <div className="flex flex-col gap-4 pt-3">
          <RepoPicker selected={repo} onSelect={(r) => setRepo(r.nameWithOwner)} />
          <Field label="Klonen nach" hint={repo ? `Neuer Ordner: ${cloneDir}/${repo.split('/')[1]} – ein vorhandener Ordner wird nie überschrieben.` : 'Über deine gh-Anmeldung; es wird nichts gepusht.'}>
            <div className="flex gap-2">
              <span className="min-w-0 flex-1 truncate rounded-[9px] border border-line2 bg-raised px-3 py-2 font-mono text-[12.5px] text-text2" title={cloneDir}>
                {cloneDir || '…'}
              </span>
              <Button
                type="button"
                onClick={async () => {
                  const res = await act('projects.pickFolder')
                  if (res) setParent(res)
                }}
              >
                <FolderOpen size={14} /> Ändern
              </Button>
            </div>
          </Field>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4 pt-3"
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
          <ColorRow color={color} onChange={setColor} />
          <button type="submit" hidden />
        </form>
      )}
      {mode === 'github' && (
        <div className="pt-4">
          <ColorRow color={color} onChange={setColor} />
        </div>
      )}
    </Modal>
  )
}

function ColorRow({ color, onChange }: { color: string; onChange: (c: string) => void }) {
  return (
    <Field label="Farbe">
      <div className="flex gap-2">
        {PROJECT_COLORS.map((c) => (
          <button
            type="button"
            key={c}
            aria-label={`Farbe ${c}`}
            onClick={() => onChange(c)}
            className={cx('h-6 w-6 rounded-md border-2 transition-transform hover:scale-110', c === color ? 'border-ink' : 'border-transparent')}
            style={{ background: `color-mix(in srgb, ${c} 22%, white)` }}
          >
            <span className="mx-auto block h-2 w-2 rounded-full" style={{ background: c }} />
          </button>
        ))}
      </div>
    </Field>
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

/**
 * Meldet das Ende eines empfangenen Gerätewechsels (auch einer Rückholung) global – das Projekt kann
 * gerade nicht geöffnet sein, und ein Fehler am Ziel wäre sonst unsichtbar (Banner bliebe einfach stehen).
 */
export function HandoffNotices() {
  const s = useStore()
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type !== 'handoff.progress' || e.role !== 'receive') return
        const name = e.projectId === INBOX_PROJECT_ID ? 'Chats ohne Projekt' : (s.projects.find((p) => p.id === e.projectId)?.name ?? 'Projekt')
        if (e.phase === 'failed') toast.error(`Gerätewechsel „${name}“ fehlgeschlagen: ${e.detail ?? 'unbekannter Fehler'}`)
        else if (e.phase === 'done') toast.success(`${name}: ${e.detail ?? 'übernommen'}`)
      }),
    [s.projects]
  )
  return null
}

/**
 * Gerätewechsel. Aus einem Projekt: das Projekt, dazu wahlweise Chats ohne Projekt („Alles mitnehmen“ = alle).
 * Aus einem Chat ohne Projekt (projectId = INBOX_PROJECT_ID): nur die gewählten Chats.
 */
export function HandoffDialog({ projectId, threadIds, onClose }: { projectId: string; threadIds?: string[]; onClose: () => void }) {
  const s = useStore()
  const onlyChats = projectId === INBOX_PROJECT_ID
  const project = s.projects.find((p) => p.id === projectId)
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const threads = useApi('threads.list', [projectId], (e) => e.type === 'thread.updated')
  const inboxThreads = useApi('threads.list', [INBOX_PROJECT_ID], (e) => e.type === 'thread.updated')
  const moving = onlyChats ? [] : (threads.data ?? []).filter((t) => t.status !== 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  // Chats ohne Projekt, die hier laufen (gesperrte sind schon auf einem anderen Gerät)
  const chats = (inboxThreads.data ?? []).filter((t) => !t.lockedByDevice).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const [picked, setPicked] = useState<Set<string>>(() => new Set(threadIds ?? []))
  const pickedIds = chats.filter((t) => picked.has(t.id)).map((t) => t.id)
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const [target, setTarget] = useState<string | null>(null)
  const pickedRef = useRef<string[]>([])
  const [progress, setProgress] = useState<{ phase: string; percent: number; detail?: string } | null>(null)
  // Beim Öffnen frisch suchen: die gespeicherte Liste kann bis zu 60 s alt sein (Leitstand dort inzwischen beendet)
  useEffect(() => {
    void invoke('devices.refresh').catch(() => undefined)
  }, [])

  useEffect(
    () =>
      onUiEvent((e) => {
        // „Alles mitnehmen“: erst das Projekt, dann die Chats – beide Fortschritte hier zeigen
        if (e.type !== 'handoff.progress' || (e.projectId !== projectId && e.projectId !== INBOX_PROJECT_ID)) return
        if (!onlyChats && e.projectId === projectId && e.phase === 'done' && pickedRef.current.length) return setProgress({ phase: 'transferring', percent: 50, detail: 'Projekt umgezogen, jetzt die Chats ohne Projekt' })
        setProgress({ phase: e.phase, percent: e.percent, detail: e.detail })
      }),
    [projectId, onlyChats]
  )
  const rank = (d: { online: boolean; leitstandRunning: boolean }) => (d.online && d.leitstandRunning ? 0 : d.online ? 1 : 2)
  const others = (devices.data ?? []).filter((d) => !d.isSelf).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const start = async (ids: string[]) => {
    if (!target || (onlyChats && !ids.length)) return
    pickedRef.current = onlyChats ? [] : ids
    setProgress({ phase: 'pausing', percent: 0 })
    const ok = await act('handoff.start', projectId, target, ids.length ? { threadIds: ids } : {})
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
            {!onlyChats && chats.length > 0 && (
              <Button disabled={!target || !!running} onClick={() => void start(chats.map((t) => t.id))}>
                Alles mitnehmen
              </Button>
            )}
            <Button variant="primary" disabled={!target || !!running || (onlyChats && !pickedIds.length)} onClick={() => void start(pickedIds)}>
              Umziehen
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <p className="m-0 text-[13px] leading-normal text-muted">
          {onlyChats
            ? 'Die gewählten Chats halten an einem sicheren Punkt an und ziehen mit Ordner, Anhängen und Artefakten über dein Tailnet um. Hier sind sie danach gesperrt, bis du sie zurückholst; alle anderen Chats bleiben hier.'
            : `Laufende Threads halten an einem sicheren Punkt an. Chat, Threads, Memory und die Arbeitsordner von ${project?.name ?? 'diesem Projekt'} ziehen über dein Tailnet um und laufen dort weiter.`}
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
        {chats.length > 0 && (
          <div className="flex flex-col gap-1 rounded-xl border border-line px-3 py-2.5">
            <span className="flex items-center text-xs text-muted">
              <span className="flex-1">{onlyChats ? 'Chats' : 'Chats ohne Projekt mitnehmen'} · {pickedIds.length} von {chats.length}</span>
              <button
                className="text-xs text-muted underline decoration-line underline-offset-2 hover:text-ink disabled:opacity-55"
                disabled={!!running}
                onClick={() => setPicked(pickedIds.length === chats.length ? new Set() : new Set(chats.map((t) => t.id)))}
              >
                {pickedIds.length === chats.length ? 'Keine' : 'Alle'}
              </button>
            </span>
            <div className="flex max-h-[180px] flex-col gap-0.5 overflow-y-auto">
              {chats.map((t) => (
                <label key={t.id} className="flex cursor-pointer items-center gap-2 rounded-md py-0.5 text-[13px]">
                  <Checkbox checked={picked.has(t.id)} disabled={!!running} onChange={() => toggle(t.id)} />
                  <HarnessLogo harness={t.harness} size={16} />
                  <span className="min-w-0 flex-1 truncate">{t.title || 'Neuer Chat'}</span>
                  <span className="text-xs text-muted">{THREAD_STATUS_LABELS[t.status]}</span>
                </label>
              ))}
            </div>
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
            Keine anderen Geräte gefunden. {PRODUCT_NAME} und Tailscale müssen auf dem Zielgerät laufen.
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
                <span className="flex items-center gap-1.5 text-xs" style={{ color: ok ? 'var(--c-ok)' : 'var(--c-faint)' }}>
                  <span className="h-[7px] w-[7px] rounded-full" style={{ background: ok ? 'var(--c-ok)' : d.online ? 'var(--c-warn)' : 'var(--c-line3)' }} />
                  {ok ? `${PRODUCT_NAME} läuft` : d.online ? `Online, ${PRODUCT_NAME} aus` : 'Offline'}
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
  const loginHints = useLoginHints()
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [choice, setChoice] = useState<HarnessModelEffortValue>({ harness: '', model: '', effort: '' })
  const h = choice.harness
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
      model: (h && choice.model.trim()) || undefined,
      effort: (h && choice.effort) || undefined,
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
          <HarnessModelEffortFields value={choice} onChange={setChoice} inheritLabel="Router entscheidet" strict={false} />
        </Field>
        <div className="flex gap-3">
          <Field label="Aufgabenart">
            <Select
              label="Aufgabenart"
              value={taskKind}
              onChange={setTaskKind}
              options={[{ value: '', label: 'Automatisch erkennen' }, ...TASK_KINDS.map((k) => ({ value: k as string, label: TASK_KIND_LABELS[k] }))]}
            />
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
