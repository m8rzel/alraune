// Project settings like in Claude: one dialog with navigation on the left, a calm page per section.
// Everything that used to be in the settings dialog and scattered across the context tab is reachable here
// (tests/project-settings.test.ts checks this).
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
import { ProjectAccounts } from '../HarnessAccounts'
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
import { localeTag, t } from '@shared/i18n'


const NAV: { id: ProjectSettingsSection; label: string; icon: ReactNode }[][] = [
  [
    { id: 'general', label: 'General', icon: <Settings2 size={15} /> },
    { id: 'notifications', label: 'Notifications', icon: <Bell size={15} /> },
    { id: 'memory', label: 'Memory', icon: <Brain size={15} /> },
    { id: 'routing', label: 'Routing', icon: <Route size={15} /> }
  ],
  [
    { id: 'environment', label: 'Environment', icon: <Cpu size={15} /> },
    { id: 'tools', label: 'Tools', icon: <ShieldCheck size={15} /> },
    { id: 'usage', label: 'Usage', icon: <Gauge size={15} /> }
  ],
  [{ id: 'advanced', label: 'Advanced', icon: <SlidersHorizontal size={15} /> }]
]

/** One setting: label and hint on the left or on top, control next to it. */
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
      toast.success(t('Project settings saved'))
    }
  }
  return (
    <>
      <Item label={t('Name')} stacked>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
      </Item>
      <Item label={t('Icon and color')} hint={t('Color and your own image are saved in the project, the choice of icon only on this device.')} stacked>
        <SymbolColorPicker project={p} />
      </Item>
      <Item label={t('Instructions for the coordinator')} hint={t('Applies to every turn in the project chat.')} stacked>
        <textarea className={cx(textareaCls, 'min-h-[110px]')} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder={t('e.g. “Short answers, emails only after approval”')} />
      </Item>
      <Item label={t('Coordinator')} hint={t('Harness, model and effort – applies from the next turn. Switching keeps the chat.')} stacked>
        <HarnessModelEffortFields value={coord} onChange={setCoord} inheritLabel={t('Default from settings')} />
      </Item>
      <ProjectAccounts projectId={p.id} />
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
          {t('Discard')}
        </Button>
        <Button variant="primary" disabled={!dirty || busy} onClick={save}>
          {t('Save')}
        </Button>
      </div>
    </>
  )
}

const NOTIFY_ROWS: { key: keyof ProjectNotifyPrefs; label: string; hint: string }[] = [
  { key: 'decisions', label: 'Needs you', hint: 'Decisions, questions and approvals from threads and the coordinator.' },
  { key: 'finished', label: 'Finished', hint: 'A thread is through and waiting for your review.' },
  { key: 'failed', label: 'Failed', hint: 'A thread was aborted.' },
  { key: 'reminders', label: 'Reminders', hint: 'When a set reminder is due.' }
]

function Notifications({ p }: { p: Project }) {
  const prefs = useApi('projects.notify.get', [p.id])
  const set = async (key: keyof ProjectNotifyPrefs, v: boolean) => {
    if (await act('projects.notify.set', p.id, { [key]: v })) prefs.reload()
  }
  return (
    <>
      <p className="m-0 pb-1 text-[13px] leading-normal text-muted">
        {t('System notifications only appear when the window is not in the foreground. Here you decide what this project may report.')}
      </p>
      {NOTIFY_ROWS.map((r) => (
        <Item key={r.key} label={t(r.label)} hint={t(r.hint)}>
          <Switch label={t(r.label)} checked={prefs.data?.[r.key] ?? true} onChange={(v) => void set(r.key, v)} />
        </Item>
      ))}
      <Item
        label={t('Coordinator reports')}
        hint={t('When a thread finishes, has a question or fails, the coordinator writes a short line in the project chat by itself – batched, with a small model. Off: just the finished notice.')}
      >
        <Switch label={t('Coordinator reports')} checked={prefs.data?.coordinatorAuto ?? true} onChange={(v) => void set('coordinatorAuto', v)} />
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
      <Item label={t('Documents')} hint={t('Goal and memory – all harnesses read along. Account-wide documents apply in every project.')} stacked>
        <div className="flex flex-col overflow-hidden rounded-xl border border-line">
          {docs.map((d) => (
            <button key={d.id} onClick={() => setOpen(d)} className="flex items-center gap-2.5 border-b border-line-soft px-3 py-2 text-left text-[13px] last:border-0 hover:bg-hover">
              <span className="font-mono text-xs">
                {d.projectId ? '' : 'konto/'}
                {d.slug}.md
              </span>
              <span className="min-w-0 flex-1 truncate text-muted">{d.kind === 'goal' ? t('Goal') : d.kind === 'routing' ? t('Routing') : d.title}</span>
            </button>
          ))}
          {title === null ? (
            <button onClick={() => setTitle('')} className="flex items-center gap-1.5 px-3 py-2 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">
              <Plus size={13} /> {t('Create document')}
            </button>
          ) : (
            <form
              className="flex p-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                void create()
              }}
            >
              <input autoFocus onBlur={create} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('Title, e.g. Preferences')} className={inputCls} />
            </form>
          )}
        </div>
      </Item>
      <Item label={t('Pinned files')} hint={t('Attached to every thread of this project as context.')} stacked>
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
      <span className="min-w-0 flex-1 truncate font-medium">{r.label ?? (TASK_KIND_LABELS[r.taskKind] ? t(TASK_KIND_LABELS[r.taskKind]) : r.taskKind)}</span>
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
      <Item label={t('Rules for this project')} hint={t('Which harness the coordinator uses for which task. Project rules take precedence over general ones.')} stacked>
        <div className="flex flex-col overflow-hidden rounded-xl border border-line">
          {own.map(row)}
          <button onClick={() => setEditing('new')} className="flex items-center gap-1.5 px-3 py-2 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">
            <Plus size={13} /> {t('Rule for this project')}
          </button>
        </div>
      </Item>
      {global.length > 0 && (
        <Item label={t('Also apply here')} hint={t('General rules from Settings → Routing.')} stacked>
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
      <Item label={t('Working folder')} hint={<span className="selectable break-all font-mono text-xs">{p.path}</span>}>
        <Button onClick={() => void invoke('ui.openFolder', p.path).then((ok) => !ok && toast.error(t('Folder not found')))}>
          <FolderOpen size={14} /> {t('In Finder')}
        </Button>
      </Item>
      <Item
        label={t('Work location')}
        hint={
          <span className="flex flex-wrap items-center gap-2">
            {describeLocation(p.location)}
            {last.data && <CheckResultBadge check={last.data} />}
          </span>
        }
      >
        <Button onClick={() => setLocOpen(true)}>{t('Change')}</Button>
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
      <Item label={t('Connectors (MCP)')} hint={t('Which connectors threads in this project may use.')} stacked>
        <ProjectConnectors projectId={p.id} />
      </Item>
      <Item label={t('Permissions')} hint={t('What agents in this project may do without asking.')} stacked>
        <PermissionsSection projectId={p.id} />
      </Item>
    </>
  )
}

function Usage({ p }: { p: Project }) {
  const costs = useApi('projects.costs', [p.id], (e) => e.type === 'thread.updated' && e.projectId === p.id)
  return (
    <>
      <Item
        label={t('Cost of all threads')}
        hint={t('Only what the harnesses report (Claude Code: list-price equivalent, Codex: tokens). Nothing estimated – otherwise “unknown”.')}
        stacked
      >
        <div data-testid="project-costs">
          <CostGrid cost={costs.data?.total} />
        </div>
      </Item>
      <Item label={t('Storage')} stacked>
        <StorageSection project={p} />
      </Item>
    </>
  )
}

function Advanced({ p }: { p: Project }) {
  const s = useStore()
  return (
    <>
      <Item label={t('Hand off to another device')} hint={t('Give the project with threads, artifacts and memory to a device in the tailnet.')}>
        <Button onClick={() => s.setDialog({ kind: 'handoff', projectId: p.id })}>{t('Hand off …')}</Button>
      </Item>
      <Item
        label={p.archived ? t('Archived') : t('Archive')}
        hint={p.archived ? t('The project is hidden. Restore brings it back.') : t('Hides the project from the sidebar. Nothing is deleted.')}
      >
        <Button onClick={() => void setArchived(p, !p.archived, s.reloadProjects)}>
          {p.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
          {p.archived ? t('Restore') : t('Archive')}
        </Button>
      </Item>
      <Item label={t('Delete project')} hint={t('Removes the project, threads and artifacts from the app. The working folder stays on disk.')}>
        <Button variant="danger" onClick={() => s.setDialog({ kind: 'deleteProject', projectId: p.id })}>
          <Trash2 size={14} /> {t('Delete …')}
        </Button>
      </Item>
      <div className="flex gap-4 pt-3 text-xs text-muted">
        <span>{t('Created {date}', { date: new Date(p.createdAt).toLocaleDateString(localeTag()) })}</span>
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
    <Modal title={t('Project settings')} onClose={onClose} width={810} height={675} bare>
      <div className="flex min-h-0 flex-1">
        <nav aria-label={t('Project settings sections')} className="flex w-[212px] flex-none flex-col gap-px overflow-y-auto border-r border-line-soft bg-raised px-2.5 py-3.5">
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
                  {t(x.label)}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-none items-center px-6 pt-4 pb-1">
            <h2 className="m-0 text-[17px] font-medium">{t(current.label)}</h2>
            <IconButton label={t('Close')} className="ml-auto -mr-2 h-7 w-7" onClick={onClose}>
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
