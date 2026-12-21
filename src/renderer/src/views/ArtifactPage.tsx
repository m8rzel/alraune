// Artefakt als eigene Seite (aus der Bibliothek geöffnet), wie bei claude.ai: schlanke Kopfzeile mit Zurück, Titel-Menü,
// rechts „Kommentieren“ (Leiste mit Kommentaren) und „Chatten“ – das wechselt ins Projekt in die geteilte Ansicht:
// Chat links (Thread, in dem das Artefakt entstand, sonst Projekt-Chat, jeweils mit Harness-Auswahl), Artefakt rechts als Tab.
import { useEffect, useState } from 'react'
import { ChevronDown, ChevronLeft, Columns2, Copy, Eye, FolderInput, FolderKanban, FolderOpen, History, LayoutGrid, Link2, MessageSquare, MessagesSquare, Redo2, RotateCcw, Send, Trash2, Undo2, X } from 'lucide-react'
import { PAGE_PIN_BOARD, WHITEBOARD_PIN_BOARD, type ArtifactVersion, type HubArtifact } from '@shared/api/hub'
import { ArtifactDetail, CurrentPreview, OldPreview } from '../components/hub/ArtifactDetail'
import { ArtifactThumbnail } from '../components/hub/ArtifactThumbnail'
import { downloadMenuEntry } from '../components/hub/downloadMenu'
import { MenuButton, type MenuEntry } from '../components/Menu'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { confirmDialog } from '../components/controls'
import { Button, IconButton, textareaCls } from '../components/ui'
import { act, onUiEvent, useApi } from '../lib/api'
import { chatWithArtifact } from '../lib/chatContext'
import { agoShort, cx } from '../lib/format'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { HeaderLead } from '../components/HeaderLead'
import { ShareButton } from '../components/share/ShareDialog'
import { ArtifactLinkButton } from '../components/share/ArtifactLink'
import { ArtifactRightsButton } from '../components/share/ArtifactRights'
import { isPdfPath } from '../components/hub/FilePreviews'
import { INBOX_PROJECT_ID } from '@shared/types'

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
  const [linkOpen, setLinkOpen] = useState(false)
  const [details, setDetails] = useState(false)
  const project = s.projects.find((p) => p.id === artifact.projectId)
  const versions = useApi('hub.artifacts.versions', [artifact.id], (e) => e.type === 'project.updated')
  useEffect(() => versions.reload(), [artifact.version]) // eslint-disable-line react-hooks/exhaustive-deps
  // Ansehen ist nur Ansehen: eine gewählte Version erscheint schreibgeschützt mit Band oben; nichts wird angelegt
  const [viewing, setViewing] = useState<number | null>(null)
  const [comparing, setComparing] = useState(false)
  const [adding, setAdding] = useState(false)
  // Wiederholen nach Rückgängig (nur in dieser Sitzung): Versionen, die zurückgenommen wurden
  const [redo, setRedo] = useState<{ stack: number[]; at: number }>({ stack: [], at: 0 })
  // Ändert jemand anderes (Harness, Koordinator) inzwischen, gilt Wiederholen nicht mehr
  useEffect(() => {
    if (redo.stack.length && artifact.version !== redo.at) setRedo({ stack: [], at: 0 })
  }, [artifact.version, redo])
  const sorted = [...(versions.data ?? [])].sort((x, y) => y.version - x.version)

  /** Legt nur dann eine neue Version an, wenn sich der Inhalt wirklich ändert. Ergebnis: neue Versionsnummer, 0 = nichts angelegt. */
  const restore = async (v: number, opts: { quiet?: boolean } = {}): Promise<number> => {
    const before = artifact.version
    const next = await act('hub.artifacts.restoreVersion', artifact.id, v)
    if (!next) return 0
    setArtifact(next)
    setViewing(null)
    onChanged()
    if (next.version === before) toast.success(`Version ${v} entspricht schon dem aktuellen Stand – nichts angelegt`)
    else if (!opts.quiet) toast.success(`Version ${v} wiederhergestellt – als neue Version ${next.version} gespeichert`)
    return next.version !== before ? next.version : 0
  }
  const restoreAsked = async (v: number) => {
    const ok = await confirmDialog(`Der Inhalt von Version ${v} wird als neue Version ${artifact.version + 1} gespeichert. Die aktuelle Version ${artifact.version} bleibt im Verlauf erhalten.`, {
      title: `Version ${v} wiederherstellen?`,
      confirmLabel: 'Wiederherstellen'
    })
    if (ok) await restore(v)
  }
  // Eine wiederhergestellte Version zählt als die, aus der sie stammt – so geht Rückgängig schrittweise weiter zurück
  const origin = (n: number): number => {
    const from = sorted.find((v) => v.version === n)?.restoredFrom
    return from && from < n ? origin(from) : n
  }
  const prev = sorted.find((v) => v.version < origin(artifact.version))
  const undo = async () => {
    if (!prev) return
    const was = artifact.version
    const next = await restore(prev.version, { quiet: true })
    if (next) {
      setRedo((r) => ({ stack: [...r.stack, origin(was)], at: next }))
      toast.success(`Rückgängig: zurück auf den Stand von Version ${prev.version}`)
    }
  }
  const redoTarget = redo.stack[redo.stack.length - 1]
  const redoNow = async () => {
    if (redoTarget === undefined) return
    const next = await restore(redoTarget, { quiet: true })
    if (!next) return // gescheitert oder schon gleich: Eintrag bleibt
    toast.success(`Wiederholt: Stand von Version ${redoTarget}`)
    setRedo((r) => ({ stack: r.stack.slice(0, -1), at: next }))
  }

  // Miniatur je Version in fester Spalte (56 × 40); lädt erst beim Sichtbarwerden, fehlt sie: Platzhalter mit Symbol
  const thumb = (version: number, kind: ArtifactVersion['kind']) => (
    <ArtifactThumbnail id={artifact.id} version={version} kind={kind} design={artifact.isDesign} changed className="h-10 w-14 flex-none overflow-hidden rounded-md border border-line" />
  )
  const versionEntry = (v: ArtifactVersion, withThumb: boolean): MenuEntry => ({
    id: `v${v.version}`,
    label: v.summary ?? (v.version === 1 ? 'Erste Fassung' : 'Neue Fassung'),
    description: [`Version ${v.version}`, v.author, versionTime(v.createdAt)].filter(Boolean).join(' · '),
    icon: withThumb ? thumb(v.version, v.kind) : undefined,
    checked: v.version === (viewing ?? artifact.version),
    hint: v.version === artifact.version ? 'aktuell' : undefined,
    onSelect: () => setViewing(v.version === artifact.version ? null : v.version)
  })
  const versionMenu = (): MenuEntry[] => {
    const groups = groupVersions(sorted)
    return [
      {
        label: prev ? 'Letzte Änderung rückgängig' : 'Nichts rückgängig zu machen',
        description: prev ? `zurück auf Version ${prev.version}` : undefined,
        icon: <Undo2 size={14} />,
        disabled: prev ? undefined : 'Es gibt erst eine Version',
        onSelect: () => void undo()
      },
      ...(redoTarget !== undefined ? [{ label: 'Wiederholen', description: `wieder Version ${redoTarget}`, icon: <Redo2 size={14} />, onSelect: () => void redoNow() }] : []),
      { kind: 'separator' },
      { kind: 'label', label: 'Versionen – klicken zum Ansehen', sticky: true },
      ...groups.slice(0, 30).map((g): MenuEntry => {
        if (g.list.length === 1) return versionEntry(g.list[0], true)
        const first = g.list[0]
        const last = g.list[g.list.length - 1]
        return {
          id: `g${first.version}`,
          label: g.restores ? `${g.list.length}× wiederhergestellt` : (first.summary ?? 'Mehrere Änderungen'),
          description: [`Versionen ${last.version}–${first.version}`, first.author, versionTime(first.createdAt)].filter(Boolean).join(' · '),
          icon: thumb(first.version, first.kind),
          submenu: g.list.map((v) => versionEntry(v, true))
        }
      }),
      { kind: 'separator' },
      { label: 'Alle Versionen und Details …', icon: <History size={14} />, onSelect: () => setDetails(true) }
    ]
  }
  // Esc kehrt aus der Versionsvorschau zur aktuellen zurück (Pfeiltasten gehören dem Inhalt: Folien, Boards)
  useEffect(() => {
    if (viewing === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return
      e.preventDefault()
      setViewing(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewing])

  /** Aus „Ohne Projekt“ in ein Projekt legen (Teilen- und Lese-Link-Dialog) */
  const moveArtifact = async (pid: string): Promise<boolean> => {
    const moved = await act('hub.artifacts.move', artifact.id, pid)
    if (!moved) return false
    setArtifact(moved)
    onChanged()
    return true
  }
  const downloadEntry = downloadMenuEntry(artifact, viewing ?? undefined)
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
    ...(downloadEntry ? [downloadEntry] : []),
    ...(artifact.kind !== 'link' ? [{ label: 'Lese-Link kopieren …', description: 'Nur dieses Artefakt, ohne Konto lesbar', icon: <Link2 size={14} />, onSelect: () => setLinkOpen(true) }] : []),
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
      <header className="drag @container flex h-12 flex-none items-center gap-1 border-b border-line-soft px-2">
        <HeaderLead />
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
          width={372}
          iconColumn={56}
          className="ml-0.5 hidden h-7 flex-none items-center gap-0.5 rounded-md px-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink md:flex"
        >
          {viewing !== null ? <Eye size={11} /> : null}v{viewing ?? artifact.version} <ChevronDown size={11} />
        </MenuButton>
        <span className="flex-1" />
        {/* Teilen gilt dem ganzen Projekt des Artefakts; aus dem Thread, in dem es entstand, auch „Als Kopie teilen“.
            Aus „Ohne Projekt“ fragt der Dialog zuerst nach einem Projekt und verschiebt das Artefakt dorthin. */}
        <ShareButton
          projectId={artifact.projectId}
          threadId={artifact.threadId}
          moveTo={moveArtifact}
        />
        {/* Lese-Link nur für dieses Artefakt (jede Art: Design, Seite, Markdown, PDF, Bild, Text); aus „Ohne Projekt“ erst verschieben */}
        <ArtifactLinkButton
          projectId={artifact.projectId}
          target={{ kind: 'artifact', id: artifact.id }}
          title={artifact.title}
          open={linkOpen}
          onOpenChange={setLinkOpen}
          moveTo={moveArtifact}
        />
        {/* Rechte je Artefakt: alles, was gemeinsam abgeglichen wird – Designs, Whiteboards und einfache Seiten (HTML, Markdown, PDF) */}
        {project && project.id !== INBOX_PROJECT_ID && (artifact.isDesign || artifact.kind === 'html' || artifact.kind === 'markdown' || (artifact.kind === 'file' && isPdfPath(artifact.path))) && <ArtifactRightsButton projectId={project.id} artifact={`design:${artifact.id}`} title={artifact.title} />}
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
          {viewing !== null && (
            <VersionBand
              version={viewing}
              current={artifact.version}
              at={sorted.find((v) => v.version === viewing)?.createdAt}
              comparing={comparing}
              canAddAsBoards={!!artifact.isDesign}
              onBack={() => setViewing(null)}
              onRestore={() => void restoreAsked(viewing)}
              onCompare={() => setComparing((c) => !c)}
              adding={adding}
              onAddAsBoards={async () => {
                if (adding) return
                const v = viewing
                setAdding(true)
                const view = await act('hub.design.addFromVersion', artifact.id, v).finally(() => setAdding(false))
                if (!view) return
                const next = await act('hub.artifacts.list', artifact.projectId)
                const a = next?.find((x) => x.id === artifact.id)
                if (a) setArtifact(a)
                setViewing(null)
                onChanged()
                toast.success(`Boards aus Version ${v} liegen jetzt neben dem aktuellen Stand (Version ${view.version})`)
              }}
            />
          )}
          <ErrorBoundary label="Die Vorschau">
            {viewing === null ? (
              <CurrentPreview artifact={artifact} />
            ) : comparing ? (
              <div className="flex min-h-0 flex-1">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-line">
                  <div className="border-b border-line-soft px-3 py-1.5 text-[12px] text-muted">Version {viewing}</div>
                  <OldPreview key={viewing} artifactId={artifact.id} version={viewing} />
                </div>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className="border-b border-line-soft px-3 py-1.5 text-[12px] text-muted">Aktuell: Version {artifact.version}</div>
                  <CurrentPreview artifact={artifact} />
                </div>
              </div>
            ) : (
              <OldPreview key={viewing} artifactId={artifact.id} version={viewing} />
            )}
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
  const boardName = (id: string) => (id === PAGE_PIN_BOARD ? 'Seite' : id === WHITEBOARD_PIN_BOARD ? 'Whiteboard' : (design.data?.manifest.boards.find((b) => b.id === id)?.name ?? `${id} (entfernt)`))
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

/** Genaue Zeit einer Version: heute nur Uhrzeit, sonst Datum und Uhrzeit. */
function versionTime(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === today.toDateString()) return `heute ${time}`
  const y = new Date(today)
  y.setDate(today.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return `gestern ${time}`
  return `${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })} ${time}`
}

/**
 * Bündelt aufeinanderfolgende Versionen für das Menü: Wiederherstellungen hintereinander zu einem Eintrag, und
 * Kleinst-Änderungen derselben Quelle kurz nacheinander (ein Zug der Harness bzw. eine Bearbeitungssitzung).
 */
export function groupVersions(sortedDesc: ArtifactVersion[]): { list: ArtifactVersion[]; restores: boolean }[] {
  const out: { list: ArtifactVersion[]; restores: boolean }[] = []
  for (const v of sortedDesc) {
    const g = out[out.length - 1]
    const last = g?.list[g.list.length - 1]
    const restore = v.restoredFrom !== null
    const near = last && Math.abs(Date.parse(last.createdAt) - Date.parse(v.createdAt)) < 10 * 60_000
    if (g && last && g.restores === restore && (restore || (near && last.author !== null && last.author === v.author))) g.list.push(v)
    else out.push({ list: [v], restores: restore })
  }
  return out
}

/** Band über einer angesehenen Version: wo man ist, und was man damit tun kann. Ansehen legt nichts an. */
function VersionBand({
  version,
  current,
  at,
  comparing,
  canAddAsBoards,
  onBack,
  onRestore,
  onCompare,
  onAddAsBoards,
  adding
}: {
  version: number
  current: number
  at?: string
  comparing: boolean
  canAddAsBoards: boolean
  onBack: () => void
  onRestore: () => void
  onCompare: () => void
  onAddAsBoards: () => void
  adding: boolean
}) {
  return (
    <div role="status" className="flex flex-none flex-wrap items-center gap-2 border-b border-line bg-raised px-3 py-2 text-[13px]">
      <Eye size={14} className="flex-none text-muted" />
      <span className="min-w-0 flex-1 text-text2">
        Du siehst <b className="font-medium text-ink">Version {version}</b>
        {at ? ` von ${versionTime(at)}` : ''}. Aktuell ist Version {current}. Ansehen ändert nichts.
      </span>
      <Button size="sm" variant="ghost" onClick={onBack}>
        Zurück zur aktuellen
      </Button>
      <Button size="sm" variant="ghost" aria-pressed={comparing} onClick={onCompare}>
        <Columns2 size={13} /> {comparing ? 'Vergleich schließen' : 'Vergleichen'}
      </Button>
      {canAddAsBoards && (
        <Button size="sm" disabled={adding} onClick={onAddAsBoards} title="Holt die Boards dieser Version als neue Boards in den aktuellen Stand – ersetzt nichts">
          <LayoutGrid size={13} /> Als neue Seite daneben legen
        </Button>
      )}
      <Button size="sm" variant="primary" onClick={onRestore}>
        <RotateCcw size={13} /> Diese Version wiederherstellen
      </Button>
    </div>
  )
}
