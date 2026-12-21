// Erster Start: Willkommen → erkannte Harnesses mit Logo und Anmeldestatus → Rechte-Stufe → erstes Projekt → fertig.
// Erscheint nur bei leerer Projektliste (frische Datenbank) oder auf Wunsch (Palette „Einrichtung erneut zeigen“).
// Überspringbar; „erledigt“ steht in den lokalen Einstellungen. Leitstand meldet nie selbst an: Login-Befehle nur anzeigen/kopieren.
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, FolderOpen, FolderSearch, RefreshCw, RotateCcw } from 'lucide-react'
import type { HarnessLoginHint } from '@shared/api/harness-login'
import type { Project } from '@shared/types'
import { act, useApi } from '../lib/api'
import { cx, PROJECT_COLORS } from '../lib/format'
import { PREF, usePref } from '../lib/prefs'
import { keysOf } from '../lib/shortcuts'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { useBinaryPicker } from './HarnessConnect'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from './HarnessLoginCard'
import { GlobalPermissionsPanel } from './phase2/GlobalPermissions'
import { HarnessLogo, HarnessStateDot, harnessName, harnessState, harnessStateLabel } from './HarnessLogo'
import { Button, inputCls, Spinner } from './ui'
import { BrandLockup } from './BrandMark'
import { PRODUCT_NAME } from '@shared/brand'

const STEPS = ['Welcome', 'Harnesses', 'Permissions', 'First project', 'Done'] as const

/** Zeigt den Ablauf, solange er nötig ist. Einmal sichtbar, bleibt er bis „Fertig“ oder „Überspringen“. */
export function OnboardingGate() {
  const s = useStore()
  const [done, setDone] = usePref<boolean | undefined>(PREF.onboardingDone, undefined)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (done === true) setOpen(false)
    else if (done === false || (s.projectsLoaded && !s.projectsMissing && s.projects.length === 0)) setOpen(true)
  }, [done, s.projectsLoaded, s.projectsMissing, s.projects.length])
  if (!open) return null
  return <Onboarding onFinish={() => setDone(true)} />
}

function Onboarding({ onFinish }: { onFinish: () => void }) {
  const s = useStore()
  const [step, setStep] = useState(0)
  const [created, setCreated] = useState<Project | null>(null)
  const next = () => setStep((v) => Math.min(STEPS.length - 1, v + 1))
  const back = () => setStep((v) => Math.max(0, v - 1))
  // Fokus in den Ablauf holen, sonst tippt man in den verdeckten Composer darunter
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const root = document.querySelector('[data-testid="onboarding"]')
      const target = root?.querySelector<HTMLElement>('[data-autofocus]') ?? root?.querySelector<HTMLElement>('section button')
      target?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [step])
  const finish = () => {
    onFinish()
    if (created) s.openProject(created.id)
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-surface animate-fade-in" role="dialog" aria-modal="true" aria-label={t('Setup')} data-testid="onboarding">
      <div className="drag flex h-12 flex-none items-center justify-end px-4">
        {step < STEPS.length - 1 && (
          <Button variant="ghost" size="sm" className="no-drag" onClick={onFinish}>
            {t('Skip')}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[620px] flex-col gap-6 px-8 pt-[6vh] pb-12">
          <ol className="flex items-center gap-2 text-xs text-muted" aria-label={t('Steps')}>
            {STEPS.map((label, i) => (
              <li key={label} className="flex items-center gap-2 whitespace-nowrap">
                <span
                  className={cx(
                    'flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-medium',
                    i < step ? 'border-ink bg-ink text-surface' : i === step ? 'border-ink text-ink' : 'border-line3 text-faint'
                  )}
                  aria-current={i === step ? 'step' : undefined}
                >
                  {i < step ? <Check size={11} /> : i + 1}
                </span>
                <span className={cx(i === step ? 'font-medium text-ink' : '')}>{t(label, undefined, 'finished')}</span>
                {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-line3" />}
              </li>
            ))}
          </ol>
          {step === 0 && <Welcome onNext={next} />}
          {step === 1 && <Harnesses onNext={next} onBack={back} />}
          {step === 2 && <Permissions onNext={next} onBack={back} />}
          {step === 3 && <FirstProject created={created} onCreated={setCreated} onNext={next} onBack={back} />}
          {step === 4 && <Finished project={created} onFinish={finish} />}
        </div>
      </div>
    </div>
  )
}

function Welcome({ onNext }: { onNext: () => void }) {
  const account = useApi('ui.account', [])
  const first = (account.data?.fullName ?? '').split(' ')[0]
  return (
    <section className="flex flex-col gap-4">
      <BrandLockup size={24} className="text-ink" />
      <h1 className="title-40">{first ? t('Welcome, {name}', { name: first }) : t('Welcome')}</h1>
      <p className="m-0 text-[15px] leading-relaxed text-text2">
        {t('{product} runs your projects with a coordinator and spreads the work across your AI subscriptions: Claude Code, Codex, Gemini CLI, OpenCode and Grok Build – each with your own login.', { product: PRODUCT_NAME })}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[14px] text-text2">
        <li>{t('1. We check which harnesses are installed and signed in.')}</li>
        <li>{t('2. You decide how freely the agents may work.')}</li>
        <li>{t('3. Optional: you create your first project from a folder.')}</li>
        <li>{t('4. Then you’re off – in the project chat or simply as a chat without a project on the home page.')}</li>
      </ul>
      <div className="flex gap-2 pt-2">
        <Button variant="primary" onClick={onNext} data-autofocus>
          {t('Let’s go')} <ArrowRight size={14} />
        </Button>
      </div>
    </section>
  )
}

function Harnesses({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  const list = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const hints = useLoginHints()
  const [busy, setBusy] = useState(false)
  const byHarness = new Map<string, HarnessLoginHint>((hints.data ?? []).map((h) => [h.harness, h]))
  useLoginRecheck((hints.data ?? []).map((h) => h.harness))
  const refresh = async () => {
    setBusy(true)
    await act('harness.refresh')
    list.reload()
    hints.reload()
    setBusy(false)
  }
  const binary = useBinaryPicker(() => (list.reload(), hints.reload()))
  const rows = list.data ?? []
  const ready = rows.filter((h) => h.status === 'connected').length
  return (
    <section className="flex flex-col gap-4">
      <h1 className="title-28">{t('Your harnesses')}</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">
        {t('{product} uses the command-line tools already on this Mac. You always sign in in your own terminal – {product} never signs you in itself.', { product: PRODUCT_NAME })}
      </p>
      {list.loading && !list.data && (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
      {list.error && !list.data && <div className="rounded-xl border border-line px-4 py-3 text-[13px] text-muted">{t('Detection unavailable: {error}', { error: list.error })}</div>}
      <div className="flex flex-col divide-y divide-line rounded-xl border border-line" data-testid="onboarding-harnesses">
        {rows.map((h) => {
          const state = harnessState(h)
          const hint = byHarness.get(h.id)
          return (
            <div key={h.id} className="flex flex-col gap-2 px-4 py-3">
              <div className="flex items-center gap-3">
                <HarnessLogo harness={h.id} size={30} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[14px] font-medium text-ink">{harnessName(h.id)}</span>
                  <span className="truncate text-xs text-muted">{[h.plan, h.version ? t('Version {version}', { version: h.version }) : null].filter(Boolean).join(' · ') || (h.installed ? t('installed') : t('not found'))}</span>
                </span>
                <span className="flex items-center gap-1.5 text-xs text-text2">
                  <HarnessStateDot state={state} />
                  {harnessStateLabel(h, state)}
                </span>
              </div>
              {hint && h.status === 'not_logged_in' && <HarnessLoginCard hint={hint} compact />}
              {!h.installed && (
                <div className="flex flex-wrap items-center gap-2 pl-[42px] text-xs text-muted" data-testid={`onboarding-pick-${h.id}`}>
                  <span className="min-w-0 flex-1">{binary.custom(h.id) ? t('Custom path not usable: {path}', { path: binary.custom(h.id) }) : t('Is the CLI somewhere else? Then choose the path yourself.')}</span>
                  <Button size="sm" onClick={() => void binary.pickBinary(h.id)}>
                    <FolderSearch size={13} /> {t('Choose CLI path …')}
                  </Button>
                  {binary.custom(h.id) && (
                    <Button size="sm" variant="ghost" onClick={() => void binary.resetBinary(h.id)}>
                      <RotateCcw size={13} /> {t('Remove custom path')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <span className="text-xs text-muted">
        {rows.length ? t('{ready} of {total} ready.', { ready, total: rows.length }) : ''} {t('You can connect missing harnesses later under Settings → Harnesses.')}
      </span>
      <div className="flex gap-2 pt-1">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft size={14} /> {t('Back')}
        </Button>
        <Button onClick={() => void refresh()} disabled={busy}>
          <RefreshCw size={14} className={cx(busy && 'animate-spin')} /> {t('Check again')}
        </Button>
        <Button variant="primary" className="ml-auto" onClick={onNext} data-autofocus>
          {t('Next')} <ArrowRight size={14} />
        </Button>
      </div>
    </section>
  )
}

function Permissions({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  return (
    <section className="flex flex-col gap-4">
      <h1 className="title-28">{t('How freely may the agents work?')}</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">
        {t('Set it once; it applies to all projects and chats without a project. Each project can get its own level later, and everything can be changed under Settings → Permissions.')}
      </p>
      <GlobalPermissionsPanel compact />
      <div className="flex gap-2 pt-1">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft size={14} /> {t('Back')}
        </Button>
        <Button variant="primary" className="ml-auto" onClick={onNext} data-autofocus>
          {t('Next')} <ArrowRight size={14} />
        </Button>
      </div>
    </section>
  )
}

function FirstProject({ created, onCreated, onNext, onBack }: { created: Project | null; onCreated: (p: Project) => void; onNext: () => void; onBack: () => void }) {
  const s = useStore()
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [showRepos, setShowRepos] = useState(false)
  const repos = useApi('ui.recentRepos', showRepos ? [] : null)
  const choose = (p: string) => {
    setPath(p)
    setName(p.split('/').filter(Boolean).pop() ?? '')
  }
  const pick = async () => {
    const res = await act('projects.pickFolder')
    if (res) choose(res)
  }
  const create = async () => {
    if (!path.trim()) return
    setBusy(true)
    const p = await act('projects.create', { name: name.trim() || (path.split('/').filter(Boolean).pop() ?? t('Project')), path: path.trim(), color: PROJECT_COLORS[0] })
    setBusy(false)
    if (p) {
      onCreated(p)
      s.reloadProjects()
      toast.success(t('Project “{name}” created', { name: p.name }))
      onNext()
    }
  }

  if (created)
    return (
      <section className="flex flex-col gap-4">
        <h1 className="title-28">{t('First project')}</h1>
        <p className="m-0 text-[14px] text-text2">
          {t('“{name}” has been created.', { name: created.name })}
        </p>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft size={14} /> {t('Back')}
          </Button>
          <Button variant="primary" className="ml-auto" onClick={onNext}>
            {t('Next')} <ArrowRight size={14} />
          </Button>
        </div>
      </section>
    )

  return (
    <section className="flex flex-col gap-4">
      <h1 className="title-28">{t('First project')}</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">{t('A project is a working folder, usually a Git repo. Each thread gets its own worktree in it.')}</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink2">
          {t('Working folder')}
          <div className="flex gap-2">
            <input
              aria-label={t('Working folder')}
              className={cx(inputCls, 'font-mono text-[13px]')}
              value={path}
              onChange={(e) => {
                setPath(e.target.value)
                if (!name || name === path.split('/').filter(Boolean).pop()) setName(e.target.value.split('/').filter(Boolean).pop() ?? '')
              }}
              placeholder={t('/Users/…/Projects/name')}
            />
            <Button type="button" onClick={() => void pick()}>
              <FolderOpen size={14} /> {t('Choose folder')}
            </Button>
          </div>
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink2">
          {t('Name')}
          <input aria-label={t('Project name')} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. atelier')} />
        </label>
        <div className="flex flex-col gap-1">
          <button type="button" className="flex items-center gap-1 self-start text-[13px] text-muted hover:text-ink" onClick={() => setShowRepos((v) => !v)} aria-expanded={showRepos}>
            {showRepos ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {t('Choose from recent repos')}
          </button>
          {showRepos && (
            <div className="flex max-h-[220px] flex-col overflow-y-auto rounded-xl border border-line p-1" data-testid="onboarding-recent-repos">
              {repos.loading && !repos.data && (
                <div className="flex justify-center py-4">
                  <Spinner />
                </div>
              )}
              {repos.data?.length === 0 && <div className="px-3 py-3 text-[13px] text-muted">{t('No Git repos found in the usual folders.')}</div>}
              {repos.data?.map((r) => (
                <button
                  type="button"
                  key={r.path}
                  onClick={() => choose(r.path)}
                  className={cx('flex flex-col rounded-lg px-2.5 py-1.5 text-left hover:bg-hover', r.path === path && 'bg-active')}
                >
                  <span className="text-[14px] text-ink">{r.name}</span>
                  <span className="truncate font-mono text-[11.5px] text-muted">{r.path}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onBack}>
            <ArrowLeft size={14} /> {t('Back')}
          </Button>
          <Button type="button" variant="ghost" className="ml-auto" onClick={onNext} title={t('Chats work without a project too')}>
            {t('Continue without a project')}
          </Button>
          <Button type="submit" variant="primary" disabled={!path.trim() || busy}>
            {busy ? t('Creating …') : t('Create project')}
          </Button>
        </div>
      </form>
    </section>
  )
}

function Finished({ project, onFinish }: { project: Project | null; onFinish: () => void }) {
  const tips: [string, string][] = [
    [keysOf('search'), t('Search everything and run commands')],
    [keysOf('new'), t('New thread in the project')],
    [keysOf('help'), t('All keyboard shortcuts')]
  ]
  return (
    <section className="flex flex-col gap-4">
      <h1 className="title-28">{t('Done', undefined, 'finished')}</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">
        {project ? t('“{name}” is ready. Write in the project chat what needs doing – the coordinator starts the right threads.', { name: project.name }) : t('You can create a project any time via “New” or {keys}.', { keys: keysOf('new') })}
      </p>
      <div className="flex flex-col rounded-xl border border-line">
        {tips.map(([k, label]) => (
          <div key={k} className="flex items-center gap-3 border-b border-line-soft px-4 py-2.5 text-[14px] last:border-0">
            <span className="flex-1 text-text2">{label}</span>
            <kbd className="rounded-md border border-line2 bg-raised px-1.5 py-0.5 font-sans text-xs">{k}</kbd>
          </div>
        ))}
      </div>
      <div className="flex">
        <Button variant="primary" className="ml-auto" onClick={onFinish} data-autofocus>
          {project ? t('Go to project') : t('Go to home')} <ArrowRight size={14} />
        </Button>
      </div>
    </section>
  )
}
