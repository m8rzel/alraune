// Artefakt als eigene Seite (aus der Bibliothek geöffnet), wie bei claude.ai: schlanke Kopfzeile mit Zurück, Titel-Menü,
// rechts „Kommentieren“ (Leiste mit Kommentaren) und „Chatten“ – das wechselt ins Projekt in die geteilte Ansicht:
// Chat links (Thread, in dem das Artefakt entstand, sonst Projekt-Chat, jeweils mit Harness-Auswahl), Artefakt rechts als Tab.
import { useEffect, useState } from 'react'
import { ChevronDown, ChevronLeft, Copy, Download, FolderInput, FolderKanban, FolderOpen, History, MessageSquare, MessagesSquare, Send, Trash2, Undo2, X } from 'lucide-react'
import { PAGE_PIN_BOARD, type HubArtifact } from '@shared/api/hub'
import { ArtifactDetail, CurrentPreview } from '../components/hub/ArtifactDetail'
import { MenuButton, type MenuEntry } from '../components/Menu'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { confirmDialog } from '../components/controls'
import { Button, IconButton, textareaCls } from '../components/ui'
import { act, onUiEvent, useApi } from '../lib/api'
import { chatWithArtifact } from '../lib/chatContext'
import { agoShort, cx } from '../lib/format'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'

export function ArtifactPage({
  artifact: initial,
  threadTitle,
  backLabel = 'Deine Bibliothek',
  onBack,
  onChanged
}: {
  artifact: HubArtifact
  threadTitle?: string | null
  backLabel?: string
  onBack: () => void
  onChanged: () => void
}) {
  const s = useStore()
  const [artifact, setArtifact] = useState(initial)
  useEffect(() => setArtifact(initial), [initial])
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [details, setDetails] = useState(false)
  const project = s.projects.find((p) => p.id === artifact.projectId)
  const versions = useApi('hub.artifacts.versions', [artifact.id], (e) => e.type === 'project.updated')
  useEffect(() => versions.reload(), [artifact.version]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Rückgängig über die Sitzung hinaus: eine ältere Version als neue Version wiederherstellen (nichts geht verloren) */
  const restore = async (v: number) => {
    const next = await act('hub.artifacts.restoreVersion', artifact.id, v)
    if (!next) return
    setArtifact(next)
    onChanged()
    toast.success(`Version ${v} wiederhergestellt – jetzt v${next.version}`)
  }
  const versionMenu = (): MenuEntry[] => {
    const list = [...(versions.data ?? [])].sort((x, y) => y.version - x.version)
    // Eine wiederhergestellte Version zählt als die, aus der sie stammt – so geht Rückgängig schrittweise weiter zurück
    const origin = (n: number): number => {
      const m = /^Wiederhergestellt aus Version (\d+)$/.exec(list.find((v) => v.version === n)?.note ?? '')
      return m && Number(m[1]) < n ? origin(Number(m[1])) : n
    }
    const prev = list.find((v) => v.version < origin(artifact.version))
    return [
      {
        label: prev ? `Letzte Änderung rückgängig` : 'Keine ältere Version',
        hint: prev ? `→ v${prev.version}` : undefined,
        icon: <Undo2 size={14} />,
        disabled: prev ? undefined : 'Es gibt erst eine Version',
        onSelect: () => prev && void restore(prev.version)
      },
      { kind: 'separator' },
      { kind: 'label', label: 'Version wiederherstellen' },
      ...list.slice(0, 30).map(
        (v): MenuEntry => ({
          label: `v${v.version}${v.note ? ` · ${v.note}` : ''}`,
          hint: agoShort(v.createdAt),
          checked: v.version === artifact.version,
          disabled: v.version === artifact.version ? 'Aktuelle Version' : undefined,
          onSelect: () => void restore(v.version)
        })
      ),
      { kind: 'separator' },
      { label: 'Alle Versionen ansehen …', icon: <History size={14} />, onSelect: () => setDetails(true) }
    ]
  }

  const menu: MenuEntry[] = [
    { label: 'Versionen und Details', icon: <History size={14} />, onSelect: () => setDetails(true) },
    {
      label: artifact.kind === 'link' ? 'Link kopieren' : 'Inhalt kopieren',
      icon: <Copy size={14} />,
      onSelect: async () => {
        const kind = await act('hub.artifacts.copy', artifact.id)
        if (kind) toast.success(kind === 'image' ? 'Bild kopiert' : kind === 'link' ? 'Link kopiert' : 'Inhalt kopiert')
      }
    },
    {
      label: 'Exportieren …',
      icon: <Download size={14} />,
      disabled: artifact.kind === 'link' ? 'Links lassen sich nicht exportieren' : undefined,
      onSelect: async () => {
        const path = await act('hub.artifacts.export', artifact.id)
        if (path) toast.success(`Exportiert nach ${path}`)
      }
    },
    {
      label: 'Im Finder zeigen',
      icon: <FolderOpen size={14} />,
      disabled: artifact.kind === 'link' ? 'Links liegen nicht als Datei vor' : undefined,
      onSelect: () => void act('hub.artifacts.reveal', artifact.id)
    },
    ...(project ? [{ label: `Im Projekt „${project.name}“ öffnen`, icon: <FolderKanban size={14} />, onSelect: () => s.openProject(project.id) }] : []),
    {
      label: 'In Projekt verschieben',
      icon: <FolderInput size={14} />,
      disabled: s.projects.filter((p) => p.id !== artifact.projectId && !p.archived).length ? undefined : 'Kein anderes Projekt',
      submenu: s.projects
        .filter((p) => p.id !== artifact.projectId && !p.archived)
        .map((p) => ({
          label: p.name,
          onSelect: async () => {
            const moved = await act('hub.artifacts.move', artifact.id, p.id)
            if (!moved) return
            setArtifact(moved)
            onChanged()
            toast.success(`Nach „${p.name}“ verschoben`)
          }
        }))
    },
    { kind: 'separator' },
    {
      label: 'Löschen …',
      icon: <Trash2 size={14} />,
      danger: true,
      onSelect: async () => {
        if (!(await confirmDialog(`„${artifact.title}“ mit allen Versionen und Kommentaren löschen? Das lässt sich nicht rückgängig machen.`, { title: 'Artefakt löschen', confirmLabel: 'Löschen', danger: true }))) return
        const r = await act('hub.artifacts.delete', artifact.id)
        if (r === undefined) return
        onChanged()
        toast.success('Gelöscht')
        onBack()
      }
    }
  ]

  // Esc führt zurück (nicht, wenn ein Dialog oder Eingabefeld den Fokus hat)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || details || s.dialog) return
      const t = e.target
      if (t instanceof Element && t.closest('[role="dialog"], [role="menu"], textarea, input')) return
      e.preventDefault()
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack, details, s.dialog])
  // ⌘W (Menü-Befehl): zurück zur Bibliothek, sofern kein Dialog offen ist (den schließt App.tsx)
  useEffect(() => onUiEvent((e) => e.type === 'app.closeTab' && !document.querySelector('[role="dialog"], [data-popover-layer]') && onBack()), [onBack])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface" data-artifact-page>
      <header className="drag flex h-12 flex-none items-center gap-1 border-b border-line-soft px-2">
        <IconButton label={`Zurück zu ${backLabel}`} className="h-8 w-8 text-muted" onClick={onBack}>
          <ChevronLeft size={16} />
        </IconButton>
        <button type="button" onClick={onBack} className="hidden h-8 items-center rounded-md px-1.5 text-[13px] text-muted hover:bg-hover hover:text-ink sm:flex">
          {backLabel}
        </button>
        <span className="px-0.5 text-[13px] text-faint" aria-hidden>
          /
        </span>
        <MenuButton items={menu} label={`Menü für ${artifact.title}`} width={260} className="flex h-8 min-w-0 items-center gap-1 rounded-md px-2 text-[13.5px] font-medium text-ink hover:bg-hover">
          <span className="min-w-0 truncate">{artifact.title}</span>
          <ChevronDown size={13} className="flex-none text-muted" />
        </MenuButton>
        <MenuButton
          items={versionMenu}
          label={`Versionen von ${artifact.title}`}
          width={300}
          className="ml-0.5 hidden h-7 flex-none items-center gap-0.5 rounded-md px-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink md:flex"
        >
          v{artifact.version} <ChevronDown size={11} />
        </MenuButton>
        <span className="flex-1" />
        <button
          type="button"
          aria-pressed={commentsOpen}
          onClick={() => setCommentsOpen((v) => !v)}
          className={cx('flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px]', commentsOpen ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
        >
          <MessageSquare size={14} /> Kommentieren
        </button>
        <button
          type="button"
          onClick={() => chatWithArtifact(s, artifact, !!threadTitle)}
          className="ml-1 flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[13px] font-medium text-surface hover:opacity-90"
        >
          <MessagesSquare size={14} /> Chatten
        </button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ErrorBoundary label="Die Vorschau">
            <CurrentPreview artifact={artifact} />
          </ErrorBoundary>
        </div>
        {commentsOpen && <CommentsAside artifact={artifact} threadTitle={threadTitle} onClose={() => setCommentsOpen(false)} onChanged={onChanged} />}
      </div>
      {details && (
        <ArtifactDetail
          artifact={artifact}
          threadTitle={threadTitle ?? undefined}
          onClose={() => setDetails(false)}
          onChanged={() => {
            onChanged()
            void act('hub.artifacts.list', artifact.projectId).then((list) => {
              const next = list?.find((x) => x.id === artifact.id)
              if (next) setArtifact(next)
            })
          }}
        />
      )}
    </div>
  )
}

function CommentsAside({ artifact, threadTitle, onClose, onChanged }: { artifact: HubArtifact; threadTitle?: string | null; onClose: () => void; onChanged: () => void }) {
  const comments = useApi('hub.artifacts.comments', [artifact.id], (e) => e.type === 'project.updated')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const design = useApi('hub.design.get', artifact.isDesign ? [artifact.id] : null)
  const boardName = (id: string) => (id === PAGE_PIN_BOARD ? 'Seite' : (design.data?.manifest.boards.find((b) => b.id === id)?.name ?? `${id} (entfernt)`))
  const [busyId, setBusyId] = useState<string | null>(null)
  const runFor = async (id: string, fn: () => Promise<unknown>) => {
    if (busyId) return
    setBusyId(id)
    await fn()
    setBusyId(null)
    comments.reload()
    onChanged()
  }
  const every = comments.data ?? []
  const all = every.filter((c) => !c.parentId) // Antworten stehen im Faden unter ihrem Kommentar
  const repliesOf = (id: string) => every.filter((r) => r.parentId === id)
  const pinNo = new Map(all.filter((c) => c.pin).map((c, i) => [c.id, i + 1]))
  const shown = onlyOpen ? all.filter((c) => !c.resolvedAt) : all
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const target = artifact.threadId ? `an den Thread${threadTitle ? ` „${threadTitle}“` : ''}` : 'in den Projekt-Chat'
  const send = async () => {
    if (!text.trim()) return
    setBusy(true)
    const c = await act('hub.artifacts.comment', artifact.id, text)
    setBusy(false)
    if (!c) return
    setText('')
    comments.reload()
    onChanged()
    if (c.error) toast.error(`Gespeichert, aber nicht zugestellt: ${c.error}`)
    else toast.success(c.deliveredTo === 'thread' ? 'An den Thread geschickt' : 'In den Projekt-Chat geschickt')
  }
  return (
    <aside aria-label="Kommentare" className="flex w-[340px] flex-none flex-col border-l border-line bg-surface">
      <div className="flex h-11 flex-none items-center gap-2 border-b border-line-soft pr-2 pl-4">
        <span className="flex-1 text-[13.5px] font-medium">Kommentare</span>
        <button
          type="button"
          aria-pressed={onlyOpen}
          onClick={() => setOnlyOpen((v) => !v)}
          className={cx('h-7 rounded-md px-2 text-[12px]', onlyOpen ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
        >
          Nur offene
        </button>
        <IconButton label="Kommentare schließen" className="h-7 w-7 text-muted" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {all.length === 0 && <div className="py-3 text-[13px] text-muted">Noch keine Kommentare. Was du schreibst, geht {target}.{artifact.isDesign ? ' Auf einem Board: Werkzeug „Kommentar“ (C) und an die Stelle klicken.' : ''}</div>}
        {all.length > 0 && shown.length === 0 && <div className="py-3 text-[13px] text-muted">Alles erledigt.</div>}
        {shown.map((c) => (
          <div key={c.id} className={cx('group/c flex flex-col gap-0.5 border-b border-line-soft py-2.5 text-[13px]', c.resolvedAt && 'text-muted')}>
            {c.pin && (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                <span className={cx('flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10.5px] font-semibold', c.resolvedAt ? 'bg-raised2 text-muted' : 'bg-accent text-accent-fg')}>{pinNo.get(c.id)}</span>
                <span className="truncate">
                  {boardName(c.pin.board)}
                  {c.pin.target ? ` · ${c.pin.target}` : ''}
                </span>
              </span>
            )}
            <span className="whitespace-pre-wrap">{c.body}</span>
            {repliesOf(c.id).map((r) => (
              <span key={r.id} className="mt-1 ml-1 flex flex-col border-l-2 border-line2 pl-2 text-[12.5px]">
                <span className="text-xs text-muted">
                  <span className="font-medium text-text2">{r.author === 'harness' ? 'Harness' : 'Du'}</span> · {agoShort(r.createdAt)}
                </span>
                <span className="whitespace-pre-wrap text-text2">{r.body}</span>
              </span>
            ))}
            {c.resolvedAt && (
              <span className="text-xs">
                <span className="font-medium text-ok">Erledigt</span>
                {c.resolution ? ` – ${c.resolution}` : ''}
              </span>
            )}
            <span className="flex items-center gap-1 text-xs text-muted">
              <span className="min-w-0 flex-1 truncate">
                v{c.version} · {agoShort(c.createdAt)} ·{' '}
                {c.draft ? <span className="text-accent">gesammelt</span> : c.error ? <span className="text-danger">nicht zugestellt</span> : c.deliveredTo === 'thread' ? 'an Thread' : 'an Projekt-Chat'}
              </span>
              {c.error && (
                <button type="button" disabled={busyId === c.id} className="rounded px-1.5 py-0.5 hover:bg-hover hover:text-ink disabled:opacity-50" onClick={() => void runFor(c.id, () => act('hub.artifacts.resendComment', c.id))}>
                  Erneut senden
                </button>
              )}
              {c.draft ? (
                <button type="button" disabled={busyId === c.id} className="rounded px-1.5 py-0.5 hover:bg-hover hover:text-ink disabled:opacity-50" onClick={() => void runFor(c.id, () => act('hub.artifacts.discardDraft', c.id))}>
                  Verwerfen
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyId === c.id}
                  className="rounded px-1.5 py-0.5 hover:bg-hover hover:text-ink disabled:opacity-50"
                  onClick={() => void runFor(c.id, () => act('hub.artifacts.resolveComment', c.id, !c.resolvedAt))}
                >
                  {c.resolvedAt ? 'Wieder öffnen' : 'Erledigt'}
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
      <div className="flex flex-none flex-col gap-2 border-t border-line-soft p-3">
        <textarea
          aria-label="Kommentar"
          rows={3}
          className={textareaCls}
          placeholder="Was soll sich ändern?"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send()
          }}
        />
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs text-muted">Geht {target}</span>
          <Button size="sm" variant="primary" disabled={busy || !text.trim()} onClick={() => void send()}>
            <Send size={12} /> Senden
          </Button>
        </div>
      </div>
    </aside>
  )
}
