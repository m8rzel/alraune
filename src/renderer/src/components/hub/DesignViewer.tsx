import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Copy, MoreHorizontal, PanelLeft, Pencil, Plus, Trash2, ArrowUp, ArrowDown, FolderInput } from 'lucide-react'
import { designGroups, type DesignBoard, type DesignChange, type DesignView } from '@shared/api/hub'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'
import { MenuButton, type MenuEntry } from '../Menu'
import { Combobox, confirmDialog } from '../controls'
import { Button, Field, IconButton, Modal, Spinner, inputCls, textareaCls } from '../ui'

type Zoom = 'fit' | 0.5 | 1

/**
 * Design mit mehreren Seiten (Boards): Seitenliste nach Gruppen, Wechsel im Kopf wie bei Claude, Board abgeschottet
 * im eigenen Schema. Struktur-Änderungen hier erzeugen je eine Version; neue Inhalte schreibt eine Harness.
 */
export function DesignViewer({ artifactId, version, atVersion }: { artifactId: string; version: number; atVersion?: number }) {
  const [view, setView] = useState<DesignView | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [sidebar, setSidebar] = useState(true)
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | { kind: 'add' } | { kind: 'group'; board: DesignBoard }>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    invoke('hub.design.get', artifactId, atVersion)
      .then((v) => {
        if (!live) return
        if (!v) return setErr('Dieses Artefakt ist kein Design.')
        setView(v)
        setErr(null)
      })
      .catch((e) => live && setErr(friendlyError(e)))
    return () => {
      live = false
    }
  }, [artifactId, version, atVersion])

  const boards = view?.manifest.boards ?? []
  const board = boards.find((b) => b.id === current) ?? boards[0] ?? null
  const groups = useMemo(() => designGroups(boards), [boards])
  const flat = groups.flatMap((g) => g.boards)
  const idx = board ? flat.findIndex((b) => b.id === board.id) : -1
  const groupNames = [...new Set(boards.map((b) => b.group).filter((g): g is string => !!g))]

  const change = async (c: DesignChange, note: string, select?: (v: DesignView) => string | null) => {
    if (busy) return
    setBusy(true)
    try {
      const v = await invoke('hub.design.change', artifactId, c, note)
      setView(v)
      const next = select?.(v)
      if (next) setCurrent(next)
    } catch (e) {
      toast.error(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  // Verschieben innerhalb der eigenen Gruppe, in der Reihenfolge, die die Liste zeigt
  const neighbour = (b: DesignBoard, dir: -1 | 1): DesignBoard | null => {
    const i = flat.findIndex((x) => x.id === b.id)
    const n = flat[i + dir]
    return n && n.group === b.group ? n : null
  }
  const move = (b: DesignBoard, dir: -1 | 1) => {
    const n = neighbour(b, dir)
    if (!n) return
    const ids = flat.map((x) => x.id)
    const i = ids.indexOf(b.id)
    ;[ids[i], ids[i + dir]] = [ids[i + dir], ids[i]]
    void change({ order: ids }, `Board „${b.name}“ verschoben`)
  }

  const boardMenu = (b: DesignBoard): MenuEntry[] => [
    { id: 'rename', label: 'Umbenennen', icon: <Pencil size={14} />, onSelect: () => setRenaming(b.id) },
    { id: 'group', label: 'Gruppe ändern …', icon: <FolderInput size={14} />, onSelect: () => setDialog({ kind: 'group', board: b }) },
    {
      id: 'dup',
      label: 'Duplizieren',
      icon: <Copy size={14} />,
      onSelect: () => void change({ duplicate: [{ id: b.id }] }, `Board „${b.name}“ dupliziert`, (v) => v.manifest.boards[v.manifest.boards.findIndex((x) => x.id === b.id) + 1]?.id ?? null)
    },
    { kind: 'separator' },
    { id: 'up', label: 'Nach oben', icon: <ArrowUp size={14} />, disabled: !neighbour(b, -1), onSelect: () => move(b, -1) },
    { id: 'down', label: 'Nach unten', icon: <ArrowDown size={14} />, disabled: !neighbour(b, 1), onSelect: () => move(b, 1) },
    { kind: 'separator' },
    {
      id: 'del',
      label: 'Löschen',
      icon: <Trash2 size={14} />,
      danger: true,
      disabled: boards.length < 2 ? 'Das letzte Board bleibt' : false,
      onSelect: async () => {
        if (!(await confirmDialog(`„${b.name}“ aus dem Design entfernen? Ältere Versionen behalten das Board.`, { title: 'Board löschen', confirmLabel: 'Löschen', danger: true }))) return
        void change({ remove: [b.id] }, `Board „${b.name}“ gelöscht`)
      }
    }
  ]

  const pageMenu = (): MenuEntry[] =>
    groups.flatMap((g, gi) => [
      ...(g.group ? [{ kind: 'label' as const, label: g.group }] : gi > 0 ? [{ kind: 'separator' as const }] : []),
      ...g.boards.map((b) => ({ id: b.id, label: b.name, checked: b.id === board?.id, onSelect: () => setCurrent(b.id) }))
    ])

  // Board auf die verfügbare Breite einpassen
  const stage = useRef<HTMLDivElement>(null)
  const [stageW, setStageW] = useState(0)
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setStageW(el.clientWidth))
    ro.observe(el)
    setStageW(el.clientWidth)
    return () => ro.disconnect()
  }, [view !== null])
  const scale = board ? (zoom === 'fit' ? Math.min(1, Math.max(0.1, (stageW - 48) / board.width)) : zoom) : 1

  if (err) return <div className="m-auto px-6 text-center text-[13px] text-muted">{err}</div>
  if (!view || !board)
    return (
      <div className="m-auto">
        <Spinner />
      </div>
    )

  const src = `leitstand-artifact://${artifactId}/${view.current ? '' : `@v${view.version}/`}boards/${board.id}.html?v=${view.version}`
  const tool = 'flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent'

  return (
    <div className="flex min-h-0 flex-1">
      {sidebar && (
        <aside className="flex w-[216px] flex-none flex-col border-r border-line-soft" aria-label="Seiten">
          <div className="flex h-9 flex-none items-center justify-between pr-1.5 pl-3">
            <span className="text-[12px] font-medium text-muted">Seiten · {boards.length}</span>
            {view.current ? (
              <IconButton label="Seite hinzufügen" onClick={() => setDialog({ kind: 'add' })}>
                <Plus size={15} />
              </IconButton>
            ) : (
              <span className="pr-1.5 text-[11.5px] text-faint">v{view.version}, nur ansehen</span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
            {groups.map((g) => (
              <div key={g.group ?? ''} className="mb-1.5">
                {g.group && <div className="truncate px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{g.group}</div>}
                {g.boards.map((b) => (
                  <div
                    key={b.id}
                    className={`group/board flex h-8 items-center rounded-md pr-1 pl-2 ${b.id === board.id ? 'bg-hover text-ink' : 'text-text2 hover:bg-hover'}`}
                  >
                    {renaming === b.id ? (
                      <input
                        autoFocus
                        defaultValue={b.name}
                        aria-label="Neuer Name"
                        className="h-6 min-w-0 flex-1 rounded border border-line2 bg-surface px-1.5 text-[13px] outline-none"
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setRenaming(null)
                          if (e.key === 'Enter') e.currentTarget.blur()
                        }}
                        onBlur={(e) => {
                          const name = e.currentTarget.value.trim()
                          setRenaming(null)
                          if (name && name !== b.name) void change({ update: [{ id: b.id, name }] }, `Board „${b.name}“ in „${name}“ umbenannt`)
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left text-[13px]"
                        onClick={() => setCurrent(b.id)}
                        onDoubleClick={() => view.current && setRenaming(b.id)}
                        aria-current={b.id === board.id ? 'page' : undefined}
                      >
                        {b.name}
                      </button>
                    )}
                    {view.current && <MenuButton
                      label={`Aktionen für ${b.name}`}
                      placement="bottom-end"
                      width={210}
                      items={() => boardMenu(b)}
                      className="flex h-6 w-6 flex-none items-center justify-center rounded text-muted opacity-0 group-hover/board:opacity-100 hover:bg-raised hover:text-ink focus-visible:opacity-100 aria-expanded:opacity-100"
                    >
                      <MoreHorizontal size={14} />
                    </MenuButton>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-2">
          <IconButton label={sidebar ? 'Seitenliste ausblenden' : 'Seitenliste einblenden'} onClick={() => setSidebar((s) => !s)}>
            <PanelLeft size={15} />
          </IconButton>
          <MenuButton label="Seite wählen" width={240} items={pageMenu} className="flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-[13px] font-medium text-ink hover:bg-hover">
            <span className="truncate">{board.group ? `${board.group} / ${board.name}` : board.name}</span>
            <ChevronDown size={13} className="flex-none text-muted" />
          </MenuButton>
          <button type="button" className={tool} disabled={idx <= 0} onClick={() => setCurrent(flat[idx - 1].id)} aria-label="Vorherige Seite">
            <ChevronLeft size={14} />
          </button>
          <button type="button" className={tool} disabled={idx >= flat.length - 1} onClick={() => setCurrent(flat[idx + 1].id)} aria-label="Nächste Seite">
            <ChevronRight size={14} />
          </button>
          <span className="ml-auto text-[12px] text-faint tabular-nums">
            {board.width} × {board.height}
            {busy && ' · speichert …'}
          </span>
          <MenuButton
            label="Zoom"
            placement="bottom-end"
            width={170}
            className={tool}
            items={[
              { id: 'fit', label: 'Einpassen', checked: zoom === 'fit', onSelect: () => setZoom('fit') },
              { id: '50', label: '50 %', checked: zoom === 0.5, onSelect: () => setZoom(0.5) },
              { id: '100', label: '100 %', checked: zoom === 1, onSelect: () => setZoom(1) }
            ]}
          >
            {Math.round(scale * 100)} % <ChevronDown size={12} />
          </MenuButton>
        </div>
        <div ref={stage} className="min-h-0 flex-1 overflow-auto bg-raised p-6">
          <div className="mx-auto overflow-hidden rounded-md bg-white shadow-[0_1px_6px_rgba(0,0,0,0.12)]" style={{ width: board.width * scale, height: board.height * scale }}>
            {/* Abgeschottet: eigenes Schema, ohne allow-same-origin */}
            <iframe
              key={src}
              title={board.name}
              src={src}
              sandbox="allow-scripts"
              className="origin-top-left border-0 bg-white"
              style={{ width: board.width, height: board.height, transform: `scale(${scale})` }}
            />
          </div>
        </div>
      </div>
      {dialog?.kind === 'add' && (
        <AddBoardDialog
          artifactId={artifactId}
          groups={groupNames}
          defaultGroup={board.group}
          onClose={() => setDialog(null)}
          onBlank={(name, group) =>
            void change(
              { add: [{ name, group, html: blankBoard(name), width: board.width, height: board.height, after: board.id }] },
              `Leeres Board „${name}“ angelegt`,
              (v) => v.manifest.boards[v.manifest.boards.findIndex((x) => x.id === board.id) + 1]?.id ?? null
            )
          }
        />
      )}
      {dialog?.kind === 'group' && (
        <GroupDialog
          board={dialog.board}
          groups={groupNames}
          onClose={() => setDialog(null)}
          onSave={(group) => void change({ update: [{ id: dialog.board.id, group }] }, group ? `Board „${dialog.board.name}“ in Gruppe „${group}“` : `Board „${dialog.board.name}“ ohne Gruppe`)}
        />
      )}
    </div>
  )
}

function GroupField({ value, onChange, groups }: { value: string; onChange: (v: string) => void; groups: string[] }) {
  return <Combobox value={value} onChange={onChange} suggestions={groups.map((g) => ({ value: g, label: g }))} label="Gruppe" placeholder="Ohne Gruppe" />
}

function GroupDialog({ board, groups, onClose, onSave }: { board: DesignBoard; groups: string[]; onClose: () => void; onSave: (group: string | null) => void }) {
  const [group, setGroup] = useState(board.group ?? '')
  return (
    <Modal
      title={`Gruppe für „${board.name}“`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onSave(group.trim() || null)
              onClose()
            }}
          >
            Speichern
          </Button>
        </>
      }
    >
      <Field label="Gruppe" hint="Leer lassen für „ohne Gruppe“. Gruppen ordnen Seiten nach Themen, z. B. Onboarding oder Einstellungen.">
        <GroupField value={group} onChange={setGroup} groups={groups} />
      </Field>
    </Modal>
  )
}

/** Neue Seite: geht als Auftrag an den Thread des Designs bzw. den Projekt-Chat – die Harness baut sie im Stil der übrigen. */
const blankBoard = (name: string) =>
  `<!DOCTYPE html>\n<html lang="de"><head><meta charset="utf-8"><title>${name.replace(/[<&]/g, '')}</title><style>body{margin:0;font:16px/1.5 -apple-system,system-ui,sans-serif}</style></head><body></body></html>\n`

function AddBoardDialog({
  artifactId,
  groups,
  defaultGroup,
  onClose,
  onBlank
}: {
  artifactId: string
  groups: string[]
  defaultGroup: string | null
  onClose: () => void
  onBlank: (name: string, group: string | null) => void
}) {
  const [name, setName] = useState('')
  const [group, setGroup] = useState(defaultGroup ?? '')
  const [brief, setBrief] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    try {
      const c = await invoke('hub.design.requestBoard', artifactId, { name, group: group.trim() || null, brief })
      if (c.error) toast.error(c.error)
      else toast.success(`Auftrag für „${name.trim()}“ ist unterwegs`)
      onClose()
    } catch (e) {
      toast.error(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Seite hinzufügen"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            disabled={!name.trim() || busy}
            onClick={() => {
              onBlank(name.trim(), group.trim() || null)
              onClose()
            }}
          >
            Leer anlegen
          </Button>
          <Button variant="primary" disabled={!name.trim() || !brief.trim() || busy} onClick={() => void send()}>
            Von der Harness bauen lassen
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-muted">„Leer anlegen“ legt die Seite sofort an. „Von der Harness bauen lassen“ schickt den Auftrag an den Thread, der das Design gebaut hat (sonst in den Projekt-Chat) – die Seite entsteht im selben Stil.</p>
        <Field label="Name">
          <input autoFocus className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Registrierung" />
        </Field>
        <Field label="Gruppe">
          <GroupField value={group} onChange={setGroup} groups={groups} />
        </Field>
        <Field label="Was soll drauf?">
          <textarea className={textareaCls} rows={4} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="Inhalt, Zweck, Besonderheiten …" />
        </Field>
      </div>
    </Modal>
  )
}
