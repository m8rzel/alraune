// Erster Start: Willkommen → erkannte Harnesses mit Logo und Anmeldestatus → Rechte-Stufe → erstes Projekt → fertig.
// Erscheint nur bei leerer Projektliste (frische Datenbank) oder auf Wunsch (Palette „Einrichtung erneut zeigen“).
// Überspringbar; „erledigt“ steht in den lokalen Einstellungen. Leitstand meldet nie selbst an: Login-Befehle nur anzeigen/kopieren.
import { useEffect, useState } from 'react'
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

const STEPS = ['Willkommen', 'Harnesses', 'Rechte', 'Erstes Projekt', 'Fertig'] as const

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
    <div className="fixed inset-0 z-40 flex flex-col bg-surface animate-fade-in" role="dialog" aria-modal="true" aria-label="Einrichtung" data-testid="onboarding">
      <div className="drag flex h-12 flex-none items-center justify-end px-4">
        {step < STEPS.length - 1 && (
          <Button variant="ghost" size="sm" className="no-drag" onClick={onFinish}>
            Überspringen
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[620px] flex-col gap-6 px-8 pt-[6vh] pb-12">
          <ol className="flex items-center gap-2 text-xs text-muted" aria-label="Schritte">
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
                <span className={cx(i === step ? 'font-medium text-ink' : '')}>{label}</span>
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
      <h1 className="m-0 font-serif text-[36px] leading-tight font-normal tracking-[-0.01em]">Willkommen{first ? `, ${first}` : ''}</h1>
      <p className="m-0 text-[15px] leading-relaxed text-text2">
        Konrad führt deine Projekte mit einem Koordinator und verteilt die Arbeit auf deine KI-Abos: Claude Code, Codex, Gemini CLI, OpenCode und Grok Build – jeweils mit deinem eigenen Login.
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[14px] text-text2">
        <li>1. Wir schauen, welche Harnesses installiert und angemeldet sind.</li>
        <li>2. Du legst fest, wie frei die Agenten arbeiten dürfen.</li>
        <li>3. Optional: Du legst dein erstes Projekt aus einem Ordner an.</li>
        <li>4. Danach geht es los – im Projekt-Chat oder einfach als Chat ohne Projekt auf der Startseite.</li>
      </ul>
      <div className="flex gap-2 pt-2">
        <Button variant="primary" onClick={onNext} data-autofocus>
          Los geht’s <ArrowRight size={14} />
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
      <h1 className="m-0 font-serif text-[30px] font-normal">Deine Harnesses</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">
        Konrad nutzt die Kommandozeilen-Werkzeuge, die schon auf diesem Mac liegen. Angemeldet wird immer in deinem eigenen Terminal – Konrad meldet dich nie selbst an.
      </p>
      {list.loading && !list.data && (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
      {list.error && !list.data && <div className="rounded-xl border border-line px-4 py-3 text-[13px] text-muted">Erkennung nicht verfügbar: {list.error}</div>}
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
                  <span className="truncate text-xs text-muted">{[h.plan, h.version ? `Version ${h.version}` : null].filter(Boolean).join(' · ') || (h.installed ? 'installiert' : 'nicht gefunden')}</span>
                </span>
                <span className="flex items-center gap-1.5 text-xs text-text2">
                  <HarnessStateDot state={state} />
                  {harnessStateLabel(h, state)}
                </span>
              </div>
              {hint && h.status === 'not_logged_in' && <HarnessLoginCard hint={hint} compact />}
              {!h.installed && (
                <div className="flex flex-wrap items-center gap-2 pl-[42px] text-xs text-muted" data-testid={`onboarding-pick-${h.id}`}>
                  <span className="min-w-0 flex-1">{binary.custom(h.id) ? `Eigener Pfad nicht nutzbar: ${binary.custom(h.id)}` : 'Liegt die CLI woanders? Dann den Pfad selbst wählen.'}</span>
                  <Button size="sm" onClick={() => void binary.pickBinary(h.id)}>
                    <FolderSearch size={13} /> Pfad zur CLI wählen …
                  </Button>
                  {binary.custom(h.id) && (
                    <Button size="sm" variant="ghost" onClick={() => void binary.resetBinary(h.id)}>
                      <RotateCcw size={13} /> Eigenen Pfad entfernen
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <span className="text-xs text-muted">
        {rows.length ? `${ready} von ${rows.length} bereit.` : ''} Fehlende Harnesses kannst du später unter „Harnesses &amp; Abos“ verbinden.
      </span>
      <div className="flex gap-2 pt-1">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft size={14} /> Zurück
        </Button>
        <Button onClick={() => void refresh()} disabled={busy}>
          <RefreshCw size={14} className={cx(busy && 'animate-spin')} /> Neu prüfen
        </Button>
        <Button variant="primary" className="ml-auto" onClick={onNext} data-autofocus>
          Weiter <ArrowRight size={14} />
        </Button>
      </div>
    </section>
  )
}

function Permissions({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  return (
    <section className="flex flex-col gap-4">
      <h1 className="m-0 font-serif text-[30px] font-normal">Wie frei dürfen die Agenten arbeiten?</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">
        Einmal festlegen, gilt für alle Projekte und Chats ohne Projekt. Jedes Projekt kann später eine eigene Stufe bekommen, alles lässt sich unter Einstellungen → Rechte ändern.
      </p>
      <GlobalPermissionsPanel compact />
      <div className="flex gap-2 pt-1">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft size={14} /> Zurück
        </Button>
        <Button variant="primary" className="ml-auto" onClick={onNext} data-autofocus>
          Weiter <ArrowRight size={14} />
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
    const p = await act('projects.create', { name: name.trim() || (path.split('/').filter(Boolean).pop() ?? 'Projekt'), path: path.trim(), color: PROJECT_COLORS[0] })
    setBusy(false)
    if (p) {
      onCreated(p)
      s.reloadProjects()
      toast.success(`Projekt „${p.name}“ angelegt`)
      onNext()
    }
  }

  if (created)
    return (
      <section className="flex flex-col gap-4">
        <h1 className="m-0 font-serif text-[30px] font-normal">Erstes Projekt</h1>
        <p className="m-0 text-[14px] text-text2">
          „{created.name}“ ist angelegt.
        </p>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft size={14} /> Zurück
          </Button>
          <Button variant="primary" className="ml-auto" onClick={onNext}>
            Weiter <ArrowRight size={14} />
          </Button>
        </div>
      </section>
    )

  return (
    <section className="flex flex-col gap-4">
      <h1 className="m-0 font-serif text-[30px] font-normal">Erstes Projekt</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">Ein Projekt ist ein Arbeitsordner, meist ein Git-Repo. Jeder Thread bekommt darin einen eigenen Worktree.</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink2">
          Arbeitsordner
          <div className="flex gap-2">
            <input
              aria-label="Arbeitsordner"
              className={cx(inputCls, 'font-mono text-[13px]')}
              value={path}
              onChange={(e) => {
                setPath(e.target.value)
                if (!name || name === path.split('/').filter(Boolean).pop()) setName(e.target.value.split('/').filter(Boolean).pop() ?? '')
              }}
              placeholder="/Users/…/Projekte/name"
            />
            <Button type="button" onClick={() => void pick()}>
              <FolderOpen size={14} /> Ordner wählen
            </Button>
          </div>
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink2">
          Name
          <input aria-label="Projektname" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. atelier" />
        </label>
        <div className="flex flex-col gap-1">
          <button type="button" className="flex items-center gap-1 self-start text-[13px] text-muted hover:text-ink" onClick={() => setShowRepos((v) => !v)} aria-expanded={showRepos}>
            {showRepos ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Aus kürzlichen Repos wählen
          </button>
          {showRepos && (
            <div className="flex max-h-[220px] flex-col overflow-y-auto rounded-xl border border-line p-1" data-testid="onboarding-recent-repos">
              {repos.loading && !repos.data && (
                <div className="flex justify-center py-4">
                  <Spinner />
                </div>
              )}
              {repos.data?.length === 0 && <div className="px-3 py-3 text-[13px] text-muted">Keine Git-Repos in den üblichen Ordnern gefunden.</div>}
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
            <ArrowLeft size={14} /> Zurück
          </Button>
          <Button type="button" variant="ghost" className="ml-auto" onClick={onNext} title="Chats gehen auch ohne Projekt">
            Ohne Projekt weiter
          </Button>
          <Button type="submit" variant="primary" disabled={!path.trim() || busy}>
            {busy ? 'Lege an …' : 'Projekt anlegen'}
          </Button>
        </div>
      </form>
    </section>
  )
}

function Finished({ project, onFinish }: { project: Project | null; onFinish: () => void }) {
  const tips: [string, string][] = [
    [keysOf('search'), 'Alles suchen und Befehle ausführen'],
    [keysOf('new'), 'Neuer Thread im Projekt'],
    [keysOf('help'), 'Alle Tastaturkürzel']
  ]
  return (
    <section className="flex flex-col gap-4">
      <h1 className="m-0 font-serif text-[30px] font-normal">Fertig</h1>
      <p className="m-0 text-[14px] leading-relaxed text-text2">
        {project ? `„${project.name}“ ist bereit. Schreib im Projekt-Chat, was ansteht – der Koordinator startet die passenden Threads.` : `Du kannst jederzeit über „Neu“ oder ${keysOf('new')} ein Projekt anlegen.`}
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
          {project ? 'Zum Projekt' : 'Zur Startseite'} <ArrowRight size={14} />
        </Button>
      </div>
    </section>
  )
}
