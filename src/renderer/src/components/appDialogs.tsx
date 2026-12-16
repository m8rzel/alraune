// Dialoge rund um Projekte und App: Umbenennen, Löschen, Neu anordnen, Projekteinstellungen, Geräte,
// Tastaturkürzel, Über Leitstand, Feedback (lokale Notiz, kein Versand).
import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, FolderOpen, Monitor, RefreshCw } from 'lucide-react'
import type { Project } from '@shared/types'
import { act, invoke, run, useApi } from '../lib/api'
import { cx, PROJECT_COLORS, relTime } from '../lib/format'
import { PREF, usePref } from '../lib/prefs'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { PROJECT_SYMBOLS } from './project-symbols'
import { Button, Field, inputCls, Modal, ProjectIcon, Spinner, textareaCls } from './ui'

function useProject(id: string): Project | undefined {
  return useStore().projects.find((p) => p.id === id)
}

export function RenameProjectDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const [name, setName] = useState(p?.name ?? '')
  if (!p) return null
  const save = async () => {
    if (!name.trim() || name.trim() === p.name) return onClose()
    if (await act('projects.update', p.id, { name: name.trim() })) {
      s.reloadProjects()
      onClose()
    }
  }
  return (
    <Modal
      title="Projekt umbenennen"
      onClose={onClose}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            Speichern
          </Button>
        </>
      }
    >
      <form
        className="pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input aria-label="Projektname" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
      </form>
    </Modal>
  )
}

export function DeleteProjectDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const [busy, setBusy] = useState(false)
  if (!p) return null
  const del = async () => {
    setBusy(true)
    const ok = await run('projects.delete', p.id)
    setBusy(false)
    if (!ok) return
    if (s.projectId === p.id) s.go('projects')
    s.reloadProjects()
    onClose()
    toast.success(`„${p.name}“ gelöscht`)
  }
  return (
    <Modal
      title="Projekt löschen?"
      onClose={onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} data-autofocus>
            Abbrechen
          </Button>
          <Button variant="danger" disabled={busy} onClick={del}>
            {busy ? 'Lösche …' : 'Endgültig löschen'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 pt-1 text-[14px] leading-normal text-text2">
        <span>
          <b className="font-medium text-ink">„{p.name}“</b> wird mit Projekt-Chat, Threads, Entscheidungen, Memory und Routing-Regeln aus Leitstand entfernt. Das lässt sich nicht rückgängig machen.
        </span>
        <span className="text-[13px] text-muted">
          Der Arbeitsordner <span className="font-mono text-[12px]">{p.path.replace(/^\/Users\/[^/]+/, '~')}</span> bleibt auf der Platte unverändert. Lieber nur ausblenden? Dann „Archivieren“.
        </span>
      </div>
    </Modal>
  )
}

export function ReorderProjectsDialog({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const [order, setOrder] = usePref<string[]>(PREF.projectOrder, [])
  const pinned = s.projects.filter((p) => p.pinned && !p.archived)
  const rank = (id: string) => {
    const i = order.indexOf(id)
    return i === -1 ? Number.MAX_SAFE_INTEGER : i
  }
  const [list, setList] = useState(() => [...pinned].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name)).map((p) => p.id))
  const move = (i: number, d: number) =>
    setList((l) => {
      const n = [...l]
      const j = i + d
      if (j < 0 || j >= n.length) return l
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })
  return (
    <Modal
      title="Angepinnte Projekte anordnen"
      onClose={onClose}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setOrder(list)
              onClose()
            }}
          >
            Fertig
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1 pt-1">
        {list.length === 0 && <span className="text-[13px] text-muted">Keine angepinnten Projekte.</span>}
        {list.map((id, i) => {
          const p = s.projects.find((x) => x.id === id)
          if (!p) return null
          return (
            <div key={id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover">
              <ProjectIcon id={p.id} name={p.name} color={p.color} size={20} />
              <span className="min-w-0 flex-1 truncate text-[14px]">{p.name}</span>
              <button aria-label={`${p.name} nach oben`} disabled={i === 0} onClick={() => move(i, -1)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink disabled:opacity-30">
                <ArrowUp size={14} />
              </button>
              <button aria-label={`${p.name} nach unten`} disabled={i === list.length - 1} onClick={() => move(i, 1)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink disabled:opacity-30">
                <ArrowDown size={14} />
              </button>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

/** Symbol- und Farbwahl (Projektkopf, Einstellungen). Farbe in der DB, Symbol lokal. */
export function SymbolColorPicker({ project, onChanged }: { project: Project; onChanged?: () => void }) {
  const s = useStore()
  const [symbols, setSymbols] = usePref<Record<string, string>>('projectSymbols', {})
  const current = symbols[project.id]
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted">Farbe</span>
        <div className="flex flex-wrap gap-1.5">
          {PROJECT_COLORS.map((c) => (
            <button
              key={c}
              aria-label={`Farbe ${c}`}
              aria-pressed={c === project.color}
              onClick={() => void act('projects.update', project.id, { color: c }).then((r) => r && (s.reloadProjects(), onChanged?.()))}
              className={cx('flex h-7 w-7 items-center justify-center rounded-lg border-2 transition-transform hover:scale-105', c === project.color ? 'border-ink' : 'border-transparent')}
              style={{ background: `color-mix(in srgb, ${c} 22%, var(--c-bg))` }}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted">Symbol</span>
        <div className="grid grid-cols-7 gap-1">
          <button
            aria-label="Initialen"
            aria-pressed={!current}
            onClick={() => {
              const n = { ...symbols }
              delete n[project.id]
              setSymbols(n)
            }}
            className={cx('flex h-8 items-center justify-center rounded-lg text-[11px] font-semibold hover:bg-hover', !current && 'bg-active')}
          >
            Aa
          </button>
          {Object.entries(PROJECT_SYMBOLS).map(([key, Icon]) => (
            <button
              key={key}
              aria-label={`Symbol ${key}`}
              aria-pressed={current === key}
              onClick={() => setSymbols({ ...symbols, [project.id]: key })}
              className={cx('flex h-8 items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink', current === key && 'bg-active text-ink')}
            >
              <Icon size={16} />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function ProjectSettingsDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const harness = useApi('harness.list', [])
  const [name, setName] = useState(p?.name ?? '')
  const [instructions, setInstructions] = useState(p?.instructions ?? '')
  const [model, setModel] = useState(p?.coordinatorModel ?? '')
  const [busy, setBusy] = useState(false)
  if (!p) return null
  const models = [...new Set([...(harness.data?.find((h) => h.id === 'claude-code')?.models ?? []), ...(p.coordinatorModel ? [p.coordinatorModel] : [])])]
  const save = async () => {
    setBusy(true)
    const res = await act('projects.update', p.id, { name: name.trim() || p.name, instructions, coordinatorModel: model || null })
    setBusy(false)
    if (res) {
      s.reloadProjects()
      toast.success('Projekteinstellungen gespeichert')
      onClose()
    }
  }
  return (
    <Modal
      title="Projekteinstellungen"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <Field label="Name">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Symbol und Farbe" hint="Die Farbe wird im Projekt gespeichert, das Symbol nur auf diesem Gerät.">
          <SymbolColorPicker project={p} />
        </Field>
        <Field label="Anweisungen für den Koordinator">
          <textarea className={cx(textareaCls, 'min-h-[110px]')} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="z. B. „Kurze Antworten, E-Mails nur nach Freigabe“" />
        </Field>
        <Field label="Modell des Koordinators" hint="Gilt ab dem nächsten Zug im Projekt-Chat.">
          <select className={inputCls} value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">Standardmodell</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Arbeitsordner">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-[9px] border border-line2 bg-raised px-3 py-2 font-mono text-[12.5px] text-text2" title={p.path}>
              {p.path}
            </span>
            <Button type="button" onClick={() => void invoke('ui.openFolder', p.path).then((ok) => !ok && toast.error('Ordner nicht gefunden'))}>
              <FolderOpen size={14} /> Im Finder
            </Button>
          </div>
        </Field>
        <div className="flex gap-4 text-xs text-muted">
          <span>Angelegt {new Date(p.createdAt).toLocaleDateString('de-DE')}</span>
          <span>Arbeitsort: {p.location === 'local' ? 'Dieser Mac' : p.location}</span>
        </div>
      </div>
    </Modal>
  )
}

export function DevicesDialog({ onClose }: { onClose: () => void }) {
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const [refreshing, setRefreshing] = useState(false)
  const list = [...(devices.data ?? [])].sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  return (
    <Modal title="Geräte" onClose={onClose} width={520}>
      <div className="flex flex-col gap-2 pt-1">
        <div className="flex items-center text-[13px] text-muted">
          Geräte im Tailnet, auf denen Leitstand laufen kann.
          <button
            className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-hover hover:text-ink"
            disabled={refreshing}
            onClick={async () => {
              setRefreshing(true)
              await act('devices.refresh')
              devices.reload()
              setRefreshing(false)
            }}
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} /> Neu suchen
          </button>
        </div>
        {devices.loading && !devices.data && (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        )}
        {devices.error && !devices.data && <div className="rounded-xl border border-dashed border-line3 p-4 text-center text-[13px] text-muted">{devices.error}</div>}
        {list.map((d) => (
          <div key={d.id} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
            <Monitor size={18} className="flex-none text-text2" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[14px] font-medium">
                {d.name}
                {d.isSelf && <span className="ml-1.5 text-xs font-normal text-muted">dieses Gerät</span>}
              </span>
              <span className="truncate text-xs text-muted">
                {d.os ?? 'unbekanntes System'} · {d.tailscaleIp ?? d.hostname}
                {d.lastSeen && !d.online ? ` · zuletzt ${relTime(d.lastSeen)}` : ''}
              </span>
            </span>
            <span className={cx('flex items-center gap-1.5 text-xs', d.online ? 'text-ok' : 'text-muted')}>
              <span className={cx('h-[7px] w-[7px] rounded-full', d.online ? 'bg-[#2E7D57]' : 'bg-faint')} />
              {d.isSelf ? 'Verbunden' : d.online ? (d.leitstandRunning ? 'Leitstand läuft' : 'Online') : 'Offline'}
            </span>
          </div>
        ))}
        {devices.data && list.length === 0 && <div className="py-4 text-center text-[13px] text-muted">Keine Geräte gefunden. Ist Tailscale verbunden?</div>}
      </div>
    </Modal>
  )
}

export const SHORTCUTS: [string, string][] = [
  ['⌘N', 'Neu (im Projekt: neuer Thread)'],
  ['⇧⌘N', 'Neues Projekt'],
  ['⌘K', 'Suchen'],
  ['⌘\\', 'Seitenleiste ein-/ausblenden'],
  ['⌘.', 'Seitenpanel ein-/ausblenden'],
  ['⌘,', 'Einstellungen'],
  ['⌘/', 'Tastaturkürzel'],
  ['Esc', 'Thread schließen bzw. Menü schließen'],
  ['Enter', 'Senden'],
  ['⇧Enter', 'Neue Zeile'],
  ['P · U · R · S · A', 'Im Projektmenü: Anheften, Ungelesen, Umbenennen, Einstellungen, Archivieren']
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Tastaturkürzel" onClose={onClose} width={480}>
      <div className="flex flex-col pt-1">
        {SHORTCUTS.map(([k, label]) => (
          <div key={k} className="flex items-center gap-3 border-b border-line-soft py-2 text-[14px] last:border-0">
            <span className="flex-1 text-text2">{label}</span>
            <kbd className="rounded-md border border-line2 bg-raised px-1.5 py-0.5 font-sans text-xs text-ink">{k}</kbd>
          </div>
        ))}
      </div>
    </Modal>
  )
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const s = useStore()
  return (
    <Modal title="Über Leitstand" onClose={onClose} width={420}>
      <div className="flex flex-col gap-2 pt-1 pb-1 text-[14px] text-text2">
        <span className="font-serif text-[26px] text-ink">Leitstand</span>
        <span>Orchestrator für Claude Code, Codex, Gemini CLI und OpenCode mit Projekt-Chat.</span>
        <span className="text-[13px] text-muted">
          Version {s.info?.version ?? '–'} · {s.info?.platform ?? ''} · Gerät {s.info?.deviceName ?? '–'}
        </span>
        <span className="text-xs text-faint">Harness-Logos: simple-icons (CC0). Marken gehören den jeweiligen Anbietern.</span>
      </div>
    </Modal>
  )
}

/** Feedback als lokale Notiz (Doc im Projekt), vorausgefüllt mit Kontext. Es wird nichts versendet. */
export function FeedbackDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [context, setContext] = useState('')
  useEffect(() => {
    if (!p) return
    setContext(
      [`- Projekt: ${p.name}`, `- Ansicht: ${s.threadId ? 'Thread' : s.rightTab === 'context' ? 'Kontext' : 'Projekt-Chat'}`, `- Version: ${s.info?.version ?? '–'} auf ${s.info?.deviceName ?? '–'}`, `- Zeit: ${new Date().toLocaleString('de-DE')}`].join('\n')
    )
  }, [p, s.threadId, s.rightTab, s.info])
  if (!p) return null
  const save = async () => {
    setBusy(true)
    const title = `Feedback ${new Date().toLocaleDateString('de-DE')}`
    const doc = await act('hub.docs.create', p.id, title)
    if (doc) await act('hub.docs.save', doc.id, { content: `# ${title}\n\n${text.trim() || '(ohne Text)'}\n\n## Kontext\n\n${context}\n` })
    setBusy(false)
    if (doc) {
      toast.withAction('Feedback als Notiz gespeichert', 'Öffnen', () => {
        s.openProject(p.id)
        s.go('docs')
      })
      onClose()
    }
  }
  return (
    <Modal
      title="Feedback senden"
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">Wird nur lokal als Doc gespeichert – nichts wird versendet.</span>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            Als Notiz speichern
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <textarea autoFocus className={cx(textareaCls, 'min-h-[120px]')} value={text} onChange={(e) => setText(e.target.value)} placeholder="Was ist dir aufgefallen? Was hast du erwartet?" />
        <Field label="Kontext (wird angehängt)">
          <textarea className={cx(textareaCls, 'min-h-[86px] font-mono text-[12px]')} value={context} onChange={(e) => setContext(e.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}
