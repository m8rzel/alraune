import { useEffect, useRef, useState } from 'react'
import { t, tn } from '@shared/i18n'
import { CircleCheck, FolderOpen, Laptop } from 'lucide-react'
import { SCHEDULE_HERE } from '@shared/api/hub'
import type { HarnessId, Project, RoutingResolution, Thread } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID, TASK_KINDS, TASK_KIND_LABELS, THREAD_STATUS_LABELS } from '@shared/types'
import { act, invoke, onUiEvent, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx, PROJECT_COLORS } from '../lib/format'
import { toast } from '../lib/toast'
import { Button, Field, HarnessBadge, inputCls, Modal, ProgressRing, ProjectIcon, Spinner, textareaCls } from './ui'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from './HarnessLoginCard'
import { BrandSvg, HarnessLogo, harnessName } from './HarnessLogo'
import { HarnessModelEffortFields, type HarnessModelEffortValue } from './HarnessModelEffortFields'
import { Checkbox, Select } from './controls'
import { projectSchedules } from '../lib/scheduleMove'
import { startWithConfirm } from './handoffConfirm'
import { RepoPicker } from './github/RepoPicker'
import { PRODUCT_NAME } from '@shared/brand'

export function NewProjectDialog({ onClose, initialPath }: { onClose: () => void; initialPath?: string }) {
  const s = useStore()
  const [mode, setMode] = useState<'folder' | 'github'>('folder')
  const [name, setName] = useState(() => (initialPath ? (initialPath.split('/').filter(Boolean).pop() ?? '') : ''))
  const [path, setPath] = useState(initialPath ?? '')
  const [color, setColor] = useState(PROJECT_COLORS[s.projects.length % PROJECT_COLORS.length])
  const [busy, setBusy] = useState(false)
  // From GitHub: choose repo, target folder (suggestion from existing projects), clone → project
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
    toast.success(t('Project “{name}” created', { name: p.name }))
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
      title={t('New project')}
      onClose={onClose}
      width={mode === 'github' ? 620 : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!canSubmit || busy} onClick={mode === 'folder' ? create : clone}>
            {busy ? (mode === 'github' ? t('Cloning …') : t('Creating …')) : mode === 'github' ? t('Clone and create') : t('Create project')}
          </Button>
        </>
      }
    >
      <div className="flex gap-4 border-b border-line-soft" role="tablist">
        {(['folder', 'github'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={cx('-mb-px flex items-center gap-1.5 border-b-2 py-2 text-[13px]', mode === k ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink')}>
            {k === 'folder' ? <FolderOpen size={14} /> : <BrandSvg id="github" size={14} />}
            {k === 'folder' ? t('Folder on this Mac') : t('From GitHub')}
          </button>
        ))}
      </div>
      {mode === 'github' ? (
        <div className="flex flex-col gap-4 pt-3">
          <RepoPicker selected={repo} onSelect={(r) => setRepo(r.nameWithOwner)} />
          <Field label={t('Clone to')} hint={repo ? t('New folder: {path} – an existing folder is never overwritten.', { path: `${cloneDir}/${repo.split('/')[1]}` }) : t('Uses your gh sign-in; nothing is pushed.')}>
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
                <FolderOpen size={14} /> {t('Change')}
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
          <Field label={t('Name')}>
            <div className="flex items-center gap-2">
              <ProjectIcon name={name || t('New')} color={color} size={28} />
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. atelier')} />
            </div>
          </Field>
          <Field label={t('Working folder')} hint={t('Usually a Git repo. Each thread gets its own worktree in it.')}>
            <div className="flex gap-2">
              <input className={cx(inputCls, 'font-mono text-[13px]')} value={path} onChange={(e) => setPath(e.target.value)} placeholder={t('/Users/…/Projects/name')} />
              <Button type="button" onClick={pick}>
                <FolderOpen size={14} /> {t('Choose')}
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
    <Field label={t('Color')}>
      <div className="flex gap-2">
        {PROJECT_COLORS.map((c) => (
          <button
            type="button"
            key={c}
            aria-label={t('Color {color}', { color: c })}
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
  idle: 'Ready',
  checking: 'Checking the target device',
  pausing: 'Threads are pausing',
  packing: 'Packing the work state',
  transferring: 'Transferring',
  importing: 'Target device is importing',
  resuming: 'Threads are resuming',
  done: 'Done',
  failed: 'Failed'
}

/**
 * Reports the end of a received device switch (including a retrieval) globally – the project may
 * not be open right now, and an error at the destination would otherwise be invisible (the banner would just stay).
 */
export function HandoffNotices() {
  const s = useStore()
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type !== 'handoff.progress' || e.role !== 'receive') return
        const name = e.projectId === INBOX_PROJECT_ID ? t('Chats without a project') : (s.projects.find((p) => p.id === e.projectId)?.name ?? t('Project'))
        if (e.phase === 'failed') toast.error(t('Device handoff “{name}” failed: {error}', { name, error: e.detail ?? t('unknown error') }))
        else if (e.phase === 'done') toast.success(`${name}: ${e.detail ?? t('taken over')}`)
      }),
    [s.projects]
  )
  return null
}

/**
 * Device switch. From a project: the project, plus optionally chats without a project ("Take everything" = all).
 * From a chat without a project (projectId = INBOX_PROJECT_ID): only the selected chats.
 */
export function HandoffDialog({ projectId, threadIds, onClose }: { projectId: string; threadIds?: string[]; onClose: () => void }) {
  const s = useStore()
  const onlyChats = projectId === INBOX_PROJECT_ID
  const project = s.projects.find((p) => p.id === projectId)
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const threads = useApi('threads.list', [projectId], (e) => e.type === 'thread.updated')
  const inboxThreads = useApi('threads.list', [INBOX_PROJECT_ID], (e) => e.type === 'thread.updated')
  const moving = onlyChats ? [] : (threads.data ?? []).filter((th) => th.status !== 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  // Chats without a project that run here (locked ones are already on another device)
  const chats = (inboxThreads.data ?? []).filter((th) => !th.lockedByDevice).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const [picked, setPicked] = useState<Set<string>>(() => new Set(threadIds ?? []))
  const pickedIds = chats.filter((th) => picked.has(th.id)).map((th) => th.id)
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const scheduleDevices = useApi('hub.schedules.devices', onlyChats ? null : [], (e) => e.type === 'schedules.updated' || e.type === 'peers.updated').data
  const tasks = projectSchedules(scheduleDevices, projectId, SCHEDULE_HERE)
  const [moveTasks, setMoveTasks] = useState(false)
  const [target, setTarget] = useState<string | null>(null)
  const tooOld = scheduleDevices?.find((d) => d.id === target && d.state === 'outdated')
  const pickedRef = useRef<string[]>([])
  /** Result of the project while the chats still move (says where the backup is) */
  const projectDone = useRef<string | undefined>(undefined)
  const [progress, setProgress] = useState<{ phase: string; percent: number; detail?: string } | null>(null)
  // Search fresh on opening: the stored list can be up to 60 s old (Leitstand there may have quit since)
  useEffect(() => {
    void invoke('devices.refresh').catch(() => undefined)
  }, [])

  useEffect(
    () =>
      onUiEvent((e) => {
        // "Take everything": first the project, then the chats – show both progresses here
        if (e.type !== 'handoff.progress' || e.phase === 'idle' || (e.projectId !== projectId && e.projectId !== INBOX_PROJECT_ID)) return
        if (!onlyChats && e.projectId === projectId && e.phase === 'done' && pickedRef.current.length) {
          projectDone.current = e.detail
          return setProgress({ phase: 'transferring', percent: 50, detail: t('Project moved, now the chats without a project') })
        }
        const before = e.phase === 'done' && e.projectId !== projectId ? projectDone.current : undefined
        setProgress({ phase: e.phase, percent: e.percent, detail: [before, e.detail].filter(Boolean).join('. ') || undefined })
      }),
    [projectId, onlyChats]
  )
  const rank = (d: { online: boolean; leitstandRunning: boolean }) => (d.online && d.leitstandRunning ? 0 : d.online ? 1 : 2)
  const others = (devices.data ?? []).filter((d) => !d.isSelf).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const start = async (ids: string[]) => {
    if (!target || (onlyChats && !ids.length)) return
    pickedRef.current = onlyChats ? [] : ids
    setProgress({ phase: 'checking', percent: 0 })
    const more = { ...(ids.length ? { threadIds: ids } : {}), ...(moveTasks && !tooOld && tasks.length ? { moveSchedules: true } : {}) }
    const ok = await startWithConfirm((o) => invoke('handoff.start', projectId, target, { ...o, ...more }), true)
    if (!ok) setProgress(null)
  }
  const running = progress && progress.phase !== 'failed' && progress.phase !== 'done'

  return (
    <Modal
      title={t('Continue on another device')}
      onClose={onClose}
      width={520}
      footer={
        progress?.phase === 'done' ? (
          <Button variant="primary" onClick={onClose}>
            {t('Close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {running ? t('Continue in background') : t('Cancel')}
            </Button>
            {!onlyChats && chats.length > 0 && (
              <Button disabled={!target || !!running} onClick={() => void start(chats.map((th) => th.id))}>
                {t('Take everything')}
              </Button>
            )}
            <Button variant="primary" disabled={!target || !!running || (onlyChats && !pickedIds.length)} onClick={() => void start(pickedIds)}>
              {t('Move', undefined, 'relocate')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <p className="m-0 text-[13px] leading-normal text-muted">
          {onlyChats
            ? t('The chosen chats pause at a safe point and move with their folder, attachments and artifacts over your tailnet. After that they’re locked here until you bring them back; all other chats stay here.')
            : project?.name
              ? t('Running threads pause at a safe point. Chat, threads, memory and the working folders of {project} move over your tailnet and keep running there.', { project: project.name })
              : t('Running threads pause at a safe point. Chat, threads, memory and the working folders of this project move over your tailnet and keep running there.')}
        </p>
        {moving.length > 0 && (
          <div className="flex flex-col gap-1 rounded-xl border border-line px-3 py-2.5">
            <span className="text-xs text-muted">{tn(moving.length, 'Moves along · {count} thread', 'Moves along · {count} threads')}</span>
            {moving.slice(0, 5).map((th) => (
              <span key={th.id} className="flex items-center gap-2 text-[13px]">
                <HarnessLogo harness={th.harness} size={18} title={harnessName(th.harness)} />
                <span className="min-w-0 flex-1 truncate">{th.title}</span>
                <span className="text-xs text-muted">{t(THREAD_STATUS_LABELS[th.status])}</span>
              </span>
            ))}
            {moving.length > 5 && <span className="text-xs text-faint">{t('and {count} more', { count: moving.length - 5 })}</span>}
          </div>
        )}
        {chats.length > 0 && (
          <div className="flex flex-col gap-1 rounded-xl border border-line px-3 py-2.5">
            <span className="flex items-center text-xs text-muted">
              <span className="flex-1">{t('{label} · {picked} of {total}', { label: onlyChats ? t('Chats') : t('Take chats without a project'), picked: pickedIds.length, total: chats.length })}</span>
              <button
                className="text-xs text-muted underline decoration-line underline-offset-2 hover:text-ink disabled:opacity-55"
                disabled={!!running}
                onClick={() => setPicked(pickedIds.length === chats.length ? new Set() : new Set(chats.map((th) => th.id)))}
              >
                {pickedIds.length === chats.length ? t('None') : t('All')}
              </button>
            </span>
            <div className="flex max-h-[180px] flex-col gap-0.5 overflow-y-auto">
              {chats.map((th) => (
                <label key={th.id} className="flex cursor-pointer items-center gap-2 rounded-md py-0.5 text-[13px]">
                  <Checkbox checked={picked.has(th.id)} disabled={!!running} onChange={() => toggle(th.id)} />
                  <HarnessLogo harness={th.harness} size={16} title={harnessName(th.harness)} />
                  <span className="min-w-0 flex-1 truncate">{th.title || t('New chat')}</span>
                  <span className="text-xs text-muted">{t(THREAD_STATUS_LABELS[th.status])}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium">{t('Devices')}</span>
          <button className="text-xs text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => void act('devices.refresh').then(() => devices.reload())}>
            {t('Search again')}
          </button>
        </div>
        {devices.loading && !devices.data && (
          <div className="flex items-center gap-2 py-4 text-[13px] text-muted">
            <Spinner /> {t('Searching for devices …')}
          </div>
        )}
        {devices.missing && <div className="rounded-xl border border-dashed border-[#D6D3CC] p-4 text-center text-[13px] text-muted">{t('Device handoff isn’t available yet.')}</div>}
        {devices.data && others.length === 0 && (
          <div className="rounded-xl border border-dashed border-[#D6D3CC] p-4 text-center text-[13px] leading-normal text-muted">
            {t('No other devices found. {product} and Tailscale must be running on the target device.', { product: PRODUCT_NAME })}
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
                  {ok ? t('{product} running', { product: PRODUCT_NAME }) : d.online ? t('Online, {product} off', { product: PRODUCT_NAME }) : t('Offline')}
                </span>
              </button>
            )
          })}
        </div>
        {tasks.length > 0 && (
          <label data-testid="move-schedules" className="flex cursor-pointer items-start gap-2 text-[13px] leading-normal">
            <Checkbox checked={moveTasks && !tooOld} disabled={!!tooOld || !!running || progress?.phase === 'done'} onChange={setMoveTasks} className="mt-[3px]" />
            <span>
              {tn(tasks.length, 'Move the scheduled task along?', 'Move {count} scheduled tasks along?')} <span className="text-muted">{tooOld ? t('{product} on {device} is too old for this. Please update it there.', { product: PRODUCT_NAME, device: tooOld.name }) : t('Otherwise paused until the project is back here.')}</span>
            </span>
          </label>
        )}
        {progress && (
          <div className="flex flex-col gap-2 rounded-xl bg-[#F5F4F0] p-3.5">
            <div className="flex items-center gap-2 text-[13px]">
              {progress.phase === 'done' ? <CircleCheck size={16} className="text-[#2E7D57]" /> : <ProgressRing value={progress.percent / 100} spin={progress.percent === 0} />}
              <span className="font-medium">{PHASE_LABELS[progress.phase] ? t(PHASE_LABELS[progress.phase], undefined, 'finished') : progress.phase}</span>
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
    const timer = setTimeout(() => {
      invoke('routing.preview', projectId, prompt, taskKind || undefined)
        .then((r) => {
          setPreview(r)
          setPreviewErr(null)
        })
        .catch(() => {
          setPreview(null)
          setPreviewErr(t('The router isn’t available yet; the coordinator decides at start.'))
        })
    }, 350)
    return () => clearTimeout(timer)
  }, [prompt, h, taskKind, projectId])

  const start = async () => {
    if (!prompt.trim()) return
    setBusy(true)
    const started = await act('threads.start', {
      projectId,
      title: title.trim() || prompt.trim().split('\n')[0].slice(0, 60),
      prompt: prompt.trim(),
      harness: h || undefined,
      model: (h && choice.model.trim()) || undefined,
      effort: (h && choice.effort) || undefined,
      taskKind: taskKind || undefined
    })
    setBusy(false)
    if (started) {
      onClose()
      s.openThread(projectId, started.id, started.title)
    }
  }

  // Chosen harness without login: card with command, start only after a detected login
  const loginHint = h ? (loginHints.data ?? []).find((x) => x.harness === h) : undefined
  const blockedByLogin = !!loginHint && !loginHint.optional
  useLoginRecheck(loginHint ? [loginHint.harness] : [])
  return (
    <Modal
      title={t('New thread')}
      onClose={onClose}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!prompt.trim() || busy || blockedByLogin} onClick={start}>
            {busy ? t('Starting …') : t('Start thread')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <Field label={t('Title')}>
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('Short and clear, e.g. Fix invoice export')} />
        </Field>
        <Field label={t('Task')}>
          <textarea
            className={textareaCls}
            rows={5}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void start()
            }}
            placeholder={t('What should be done? The thread automatically gets the project instructions, target picture and memory.')}
          />
        </Field>
        <Field label="Harness">
          <HarnessModelEffortFields value={choice} onChange={setChoice} inheritLabel={t('Router decides')} strict={false} />
        </Field>
        <div className="flex gap-3">
          <Field label={t('Task type')}>
            <Select
              label={t('Task type')}
              value={taskKind}
              onChange={setTaskKind}
              options={[{ value: '', label: t('Detect automatically') }, ...TASK_KINDS.map((k) => ({ value: k as string, label: t(TASK_KIND_LABELS[k]) }))]}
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
