// Projekteinstellungen wie in Claude: ein Dialog mit Navigation links, je Bereich eine ruhige Seite.
// Alles, was früher im Einstellungsdialog und verstreut im Kontext-Tab lag, ist hier erreichbar
// (tests/project-settings.test.ts prüft das).
import { useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, Bell, Brain, Cpu, FolderOpen, Gauge, Plus, Route, Settings2, ShieldCheck, SlidersHorizontal, Trash2, X } from 'lucide-react'
import type { MemoryDoc, Project, RoutingRule } from '@shared/types'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import type { ProjectNotifyPrefs } from '@shared/api/project-tools'
import { act, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore, type ProjectSettingsSection } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Button, IconButton, inputCls, Modal, Switch, textareaCls } from '../ui'
import { SymbolColorPicker } from '../appDialogs'
import { HarnessModelEffortFields, type HarnessModelEffortValue } from '../HarnessModelEffortFields'
import { ProjectConnectors, ProjectGithub } from './ProjectIntegrations'
import { PermissionsSection } from '../phase2/PermissionsSection'
import { LocationDialog } from '../locations/LocationDialog'
import { describeLocation, splitLocation } from '../locations/format'
import { CheckResultBadge } from '../locations/CheckResultBadge'
import { MemoryEditor } from '../MemoryEditor'
import { RuleDialog } from '../RuleDialog'
import { HarnessLogo } from '../HarnessLogo'
import { CostGrid } from '../review/cost'
import { PinnedFilesSection, StorageSection } from '../../views/project/ContextExtras'
import { setArchived } from '../projectMenu'


const NAV: { id: ProjectSettingsSection; label: string; icon: ReactNode }[][] = [
  [
    { id: 'general', label: 'Allgemein', icon: <Settings2 size={15} /> },
    { id: 'notifications', label: 'Benachrichtigungen', icon: <Bell size={15} /> },
    { id: 'memory', label: 'Gedächtnis', icon: <Brain size={15} /> },
    { id: 'routing', label: 'Routing', icon: <Route size={15} /> }
  ],
  [
    { id: 'environment', label: 'Umgebung', icon: <Cpu size={15} /> },
    { id: 'tools', label: 'Werkzeuge', icon: <ShieldCheck size={15} /> },
    { id: 'usage', label: 'Nutzung', icon: <Gauge size={15} /> }
  ],
  [{ id: 'advanced', label: 'Erweitert', icon: <SlidersHorizontal size={15} /> }]
]

/** Eine Einstellung: Beschriftung und Hinweis links bzw. oben, Steuerung daneben. */
function Item({ label, hint, children, stacked }: { label: string; hint?: ReactNode; children: ReactNode; stacked?: boolean }) {
  return (
    <div className={cx('flex gap-4 border-b border-line-soft py-4 last:border-0', stacked ? 'flex-col gap-2.5' : 'items-start')}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[14px] font-medium">{label}</span>
        {hint && <span className="text-[13px] leading-normal text-muted">{hint}</span>}
      </div>
      <div className={cx('min-w-0', stacked ? 'w-full' : 'flex-none')}>{children}</div>
    </div>
  )
}

function General({ p }: { p: Project }) {
  const s = useStore()
  const [name, setName] = useState(p.name)
  const [instructions, setInstructions] = useState(p.instructions)
  const [coord, setCoord] = useState<HarnessModelEffortValue>({ harness: p.coordinatorHarness ?? '', model: p.coordinatorModel ?? '', effort: p.coordinatorEffort ?? '' })
  const [busy, setBusy] = useState(false)
  const coordChanged = (coord.harness || null) !== p.coordinatorHarness || (coord.model.trim() || null) !== p.coordinatorModel || (coord.effort || null) !== p.coordinatorEffort
  const dirty = (name.trim() || p.name) !== p.name || instructions !== p.instructions || coordChanged
  const save = async () => {
    setBusy(true)
    let res = await act('projects.update', p.id, { name: name.trim() || p.name, instructions })
    if (res && coordChanged) res = await act('coordinator.set', p.id, { harness: coord.harness || null, model: coord.model.trim() || null, effort: coord.effort || null })
    setBusy(false)
    if (res) {
      s.reloadProjects()
      toast.success('Projekteinstellungen gespeichert')
    }
  }
  return (
    <>
      <Item label="Name" stacked>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
      </Item>
      <Item label="Symbol und Farbe" hint="Die Farbe wird im Projekt gespeichert, das Symbol nur auf diesem Gerät." stacked>
        <SymbolColorPicker project={p} />
      </Item>
      <Item label="Anweisungen für den Koordinator" hint="Gilt für jeden Zug im Projekt-Chat." stacked>
        <textarea className={cx(textareaCls, 'min-h-[110px]')} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="z. B. „Kurze Antworten, E-Mails nur nach Freigabe“" />
      </Item>
      <Item label="Koordinator" hint="Harness, Modell und Aufwand – gilt ab dem nächsten Zug. Ein Wechsel behält den Chat." stacked>
        <HarnessModelEffortFields value={coord} onChange={setCoord} inheritLabel="Standard aus den Einstellungen" />
      </Item>
      <div className="sticky -bottom-4 -mb-4 flex justify-end gap-2 border-t border-line-soft bg-pop pt-3 pb-4">
        <Button
          variant="ghost"
          disabled={!dirty || busy}
          onClick={() => {
            setName(p.name)
            setInstructions(p.instructions)
            setCoord({ harness: p.coordinatorHarness ?? '', model: p.coordinatorModel ?? '', effort: p.coordinatorEffort ?? '' })
          }}
        >
          Verwerfen
        </Button>
        <Button variant="primary" disabled={!dirty || busy} onClick={save}>
          Speichern
        </Button>
      </div>
    </>
  )
}

const NOTIFY_ROWS: { key: keyof ProjectNotifyPrefs; label: string; hint: string }[] = [
  { key: 'decisions', label: 'Braucht dich', hint: 'Entscheidungen, Fragen und Freigaben aus Threads und Koordinator.' },
  { key: 'finished', label: 'Fertig', hint: 'Ein Thread ist durch und wartet auf deinen Review.' },
  { key: 'failed', label: 'Fehlgeschlagen', hint: 'Ein Thread ist abgebrochen.' },
  { key: 'reminders', label: 'Erinnerungen', hint: 'Wenn eine gesetzte Erinnerung fällig wird.' }
]

function Notifications({ p }: { p: Project }) {
  const prefs = useApi('projects.notify.get', [p.id])
  const set = async (key: keyof ProjectNotifyPrefs, v: boolean) => {
    if (await act('projects.notify.set', p.id, { [key]: v })) prefs.reload()
  }
  return (
    <>
      <p className="m-0 pb-1 text-[13px] leading-normal text-muted">System-Mitteilungen erscheinen nur, wenn das Fenster nicht im Vordergrund ist. Hier legst du fest, was dieses Projekt melden darf.</p>
      {NOTIFY_ROWS.map((r) => (
        <Item key={r.key} label={r.label} hint={r.hint}>
          <Switch label={r.label} checked={prefs.data?.[r.key] ?? true} onChange={(v) => void set(r.key, v)} />
        </Item>
      ))}
      <Item label="Koordinator meldet sich" hint="Ist ein Thread fertig, hat eine Frage oder scheitert, schreibt der Koordinator von selbst eine kurze Zeile in den Projekt-Chat – gebündelt, mit kleinem Modell. Aus: es bleibt bei der Fertig-Meldung.">
        <Switch label="Koordinator meldet sich" checked={prefs.data?.coordinatorAuto ?? true} onChange={(v) => void set('coordinatorAuto', v)} />
      </Item>
    </>
  )
}

function Memory({ p }: { p: Project }) {
  const memory = useApi('memory.list', [p.id], (e) => e.type === 'memory.updated' && (e.projectId === p.id || e.projectId === null))
  const [open, setOpen] = useState<MemoryDoc | null>(null)
  const [title, setTitle] = useState<string | null>(null)
  const docs = (memory.data ?? []).filter((d) => d.kind !== 'instructions')
  const create = async () => {
    if (!title?.trim()) return setTitle(null)
    const d = await act('memory.create', p.id, title.trim(), 'memory')
    setTitle(null)
    if (d) {
      memory.reload()
      setOpen(d)
    }
  }
  return (
    <>
      <Item label="Dokumente" hint="Zielbild und Memory – alle Harnesses lesen mit. Konto-weite Dokumente gelten in jedem Projekt." stacked>
        <div className="flex flex-col overflow-hidden rounded-xl border border-line">
          {docs.map((d) => (
            <button key={d.id} onClick={() => setOpen(d)} className="flex items-center gap-2.5 border-b border-line-soft px-3 py-2 text-left text-[13px] last:border-0 hover:bg-hover">
              <span className="font-mono text-xs">
                {d.projectId ? '' : 'konto/'}
                {d.slug}.md
              </span>
              <span className="min-w-0 flex-1 truncate text-muted">{d.kind === 'goal' ? 'Zielbild' : d.kind === 'routing' ? 'Routing' : d.title}</span>
            </button>
          ))}
          {title === null ? (
            <button onClick={() => setTitle('')} className="flex items-center gap-1.5 px-3 py-2 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">
              <Plus size={13} /> Dokument anlegen
            </button>
          ) : (
            <form
              className="flex p-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                void create()
              }}
            >
              <input autoFocus onBlur={create} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Titel, z. B. Präferenzen" className={inputCls} />
            </form>
          )}
        </div>
      </Item>
      <Item label="Angeheftete Dateien" hint="Liegen jedem Thread dieses Projekts als Kontext bei." stacked>
        <PinnedFilesSection project={p} />
      </Item>
      {open && <MemoryEditor doc={open} onClose={() => setOpen(null)} onSaved={() => memory.reload()} />}
    </>
  )
}

function Routing({ p }: { p: Project }) {
  const rules = useApi('routing.rules', [p.id], (e) => e.type === 'routing.updated')
  const [editing, setEditing] = useState<RoutingRule | 'new' | null>(null)
  const list = rules.data ?? []
  const row = (r: RoutingRule) => (
    <button key={r.id} onClick={() => setEditing(r)} className={cx('flex items-center gap-2.5 border-b border-line-soft px-3 py-2.5 text-left text-[13px] last:border-0 hover:bg-hover', !r.enabled && 'opacity-55')}>
      <span className="min-w-0 flex-1 truncate font-medium">{r.label ?? TASK_KIND_LABELS[r.taskKind] ?? r.taskKind}</span>
      <HarnessLogo harness={r.harness} size={18} />
      <span className="whitespace-nowrap text-text2">
        {HARNESS_LABELS[r.harness]}
        {r.model && <span className="text-muted"> · {r.model}</span>}
      </span>
    </button>
  )
  const own = list.filter((r) => r.projectId === p.id)
  const global = list.filter((r) => r.projectId === null)
  return (
    <>
      <Item label="Regeln für dieses Projekt" hint="Welche Harness der Koordinator für welche Aufgabe nimmt. Projektregeln gehen den allgemeinen vor." stacked>
        <div className="flex flex-col overflow-hidden rounded-xl border border-line">
          {own.map(row)}
          <button onClick={() => setEditing('new')} className="flex items-center gap-1.5 px-3 py-2 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">
            <Plus size={13} /> Regel für dieses Projekt
          </button>
        </div>
      </Item>
      {global.length > 0 && (
        <Item label="Gelten auch hier" hint="Allgemeine Regeln aus Einstellungen → Routing." stacked>
          <div className="flex flex-col overflow-hidden rounded-xl border border-line">{global.map(row)}</div>
        </Item>
      )}
      {editing && <RuleDialog rule={editing === 'new' ? undefined : editing} defaultProjectId={p.id} onClose={() => setEditing(null)} onSaved={() => rules.reload()} />}
    </>
  )
}

function Environment({ p }: { p: Project }) {
  const [locOpen, setLocOpen] = useState(false)
  const remote = splitLocation(p.location).kind !== 'local'
  const last = useApi('locations.lastCheck', remote ? [p.id, p.location] : null, (e) => e.type === 'project.updated' && e.projectId === p.id)
  return (
    <>
      <Item label="Arbeitsordner" hint={<span className="selectable break-all font-mono text-xs">{p.path}</span>}>
        <Button onClick={() => void invoke('ui.openFolder', p.path).then((ok) => !ok && toast.error('Ordner nicht gefunden'))}>
          <FolderOpen size={14} /> Im Finder
        </Button>
      </Item>
      <Item
        label="Arbeitsort"
        hint={
          <span className="flex flex-wrap items-center gap-2">
            {describeLocation(p.location)}
            {last.data && <CheckResultBadge check={last.data} />}
          </span>
        }
      >
        <Button onClick={() => setLocOpen(true)}>Ändern</Button>
      </Item>
      <Item label="GitHub" stacked>
        <ProjectGithub project={p} />
      </Item>
      {locOpen && (
        <LocationDialog
          project={p}
          onClose={() => {
            setLocOpen(false)
            last.reload()
          }}
        />
      )}
    </>
  )
}

function Tools({ p }: { p: Project }) {
  return (
    <>
      <Item label="Connectors (MCP)" hint="Welche Connectors Threads in diesem Projekt nutzen dürfen." stacked>
        <ProjectConnectors projectId={p.id} />
      </Item>
      <Item label="Rechte" hint="Was Agenten in diesem Projekt ohne Rückfrage dürfen." stacked>
        <PermissionsSection projectId={p.id} />
      </Item>
    </>
  )
}

function Usage({ p }: { p: Project }) {
  const costs = useApi('projects.costs', [p.id], (e) => e.type === 'thread.updated' && e.projectId === p.id)
  return (
    <>
      <Item label="Kosten aller Threads" hint="Nur was die Harnesses melden (Claude Code: Listenpreis-Gegenwert, Codex: Token). Nichts geschätzt – sonst „unbekannt“." stacked>
        <div data-testid="project-costs">
          <CostGrid cost={costs.data?.total} />
        </div>
      </Item>
      <Item label="Speicher" stacked>
        <StorageSection project={p} />
      </Item>
    </>
  )
}

function Advanced({ p }: { p: Project }) {
  const s = useStore()
  return (
    <>
      <Item label="Auf ein anderes Gerät übergeben" hint="Projekt samt Threads, Artefakten und Gedächtnis an ein Gerät im Tailnet geben.">
        <Button onClick={() => s.setDialog({ kind: 'handoff', projectId: p.id })}>Übergeben …</Button>
      </Item>
      <Item label={p.archived ? 'Archiviert' : 'Archivieren'} hint={p.archived ? 'Das Projekt ist ausgeblendet. Wiederherstellen holt es zurück.' : 'Blendet das Projekt aus der Seitenleiste aus. Nichts wird gelöscht.'}>
        <Button onClick={() => void setArchived(p, !p.archived, s.reloadProjects)}>
          {p.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
          {p.archived ? 'Wiederherstellen' : 'Archivieren'}
        </Button>
      </Item>
      <Item label="Projekt löschen" hint="Entfernt Projekt, Threads und Artefakte aus der App. Der Arbeitsordner bleibt auf der Platte.">
        <Button variant="danger" onClick={() => s.setDialog({ kind: 'deleteProject', projectId: p.id })}>
          <Trash2 size={14} /> Löschen …
        </Button>
      </Item>
      <div className="flex gap-4 pt-3 text-xs text-muted">
        <span>Angelegt {new Date(p.createdAt).toLocaleDateString('de-DE')}</span>
        <span className="selectable font-mono">{p.id}</span>
      </div>
    </>
  )
}

export function ProjectSettingsDialog({ projectId, section, onClose }: { projectId: string; section?: ProjectSettingsSection; onClose: () => void }) {
  const p = useStore().projects.find((x) => x.id === projectId)
  const [sec, setSec] = useState<ProjectSettingsSection>(section ?? 'general')
  if (!p) return null
  const current = NAV.flat().find((x) => x.id === sec)!
  return (
    <Modal title="Projekteinstellungen" onClose={onClose} width={810} height={675} bare>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Bereiche der Projekteinstellungen" className="flex w-[212px] flex-none flex-col gap-px overflow-y-auto border-r border-line-soft bg-raised px-2.5 py-3.5">
          <div className="truncate px-2.5 pb-2.5 text-[13px] text-muted" title={p.name}>
            {p.name}
          </div>
          {NAV.map((group, gi) => (
            <div key={gi} className={cx('flex flex-col gap-px', gi > 0 && 'mt-2 border-t border-line-soft pt-2')}>
              {group.map((x) => (
                <button
                  key={x.id}
                  aria-current={sec === x.id ? 'page' : undefined}
                  onClick={() => setSec(x.id)}
                  className={cx('flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px]', sec === x.id ? 'bg-active font-medium text-ink' : 'text-text2 hover:bg-hover hover:text-ink')}
                >
                  <span className="text-muted">{x.icon}</span>
                  {x.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-none items-center px-6 pt-4 pb-1">
            <h2 className="m-0 text-[17px] font-medium">{current.label}</h2>
            <IconButton label="Schließen" className="ml-auto -mr-2 h-7 w-7" onClick={onClose}>
              <X size={15} />
            </IconButton>
          </header>
          <div key={sec} className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
            {sec === 'general' && <General p={p} />}
            {sec === 'notifications' && <Notifications p={p} />}
            {sec === 'memory' && <Memory p={p} />}
            {sec === 'routing' && <Routing p={p} />}
            {sec === 'environment' && <Environment p={p} />}
            {sec === 'tools' && <Tools p={p} />}
            {sec === 'usage' && <Usage p={p} />}
            {sec === 'advanced' && <Advanced p={p} />}
          </div>
        </section>
      </div>
    </Modal>
  )
}
