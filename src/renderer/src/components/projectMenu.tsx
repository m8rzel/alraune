// Gemeinsames Projektmenü (Rechtsklick, „···“ in Seitenleiste, Karten und Projektkopf) mit Kürzeln wie claude.ai.
import { Archive, ArchiveRestore, Download, Eye, EyeOff, FolderOpen, ListOrdered, Pencil, Pin, PinOff, Settings, Trash2 } from 'lucide-react'
import type { Project } from '@shared/types'
import { act, invoke } from '../lib/api'
import { getPref, PREF, setPref } from '../lib/prefs'
import { toast } from '../lib/toast'
import type { DialogState } from '../lib/store'
import type { MenuEntry } from './Menu'

interface Ctx {
  setDialog: (d: DialogState) => void
  reloadProjects: () => void
  /** Hat das Projekt ungelesene Threads (vom Hauptprozess)? */
  threadsUnread?: boolean
}

export function isProjectMarkedUnread(id: string): boolean {
  return !!getPref<Record<string, boolean>>(PREF.projectUnread, {})[id]
}

function setUnread(id: string, v: boolean): void {
  const map = { ...getPref<Record<string, boolean>>(PREF.projectUnread, {}) }
  if (v) map[id] = true
  else delete map[id]
  setPref(PREF.projectUnread, map)
}

export async function setArchived(p: Project, archived: boolean, reload: () => void): Promise<void> {
  const res = await act('projects.update', p.id, { archived })
  if (!res) return
  reload()
  if (archived)
    toast.withAction(`„${p.name}“ archiviert`, 'Rückgängig', () => {
      void act('projects.update', p.id, { archived: false }).then(() => reload())
    })
  else toast.success(`„${p.name}“ wiederhergestellt`)
}

export function projectMenuItems(p: Project, ctx: Ctx): MenuEntry[] {
  const unread = isProjectMarkedUnread(p.id) || !!ctx.threadsUnread
  return [
    {
      label: p.pinned ? 'Loslösen' : 'Anheften',
      icon: p.pinned ? <PinOff size={15} /> : <Pin size={15} />,
      shortcut: 'P',
      onSelect: () => void act('projects.update', p.id, { pinned: !p.pinned }).then((r) => r && ctx.reloadProjects())
    },
    {
      label: unread ? 'Als gelesen markieren' : 'Als ungelesen markieren',
      icon: unread ? <Eye size={15} /> : <EyeOff size={15} />,
      shortcut: 'U',
      onSelect: () => {
        if (unread) {
          setUnread(p.id, false)
          if (ctx.threadsUnread)
            void invoke('threads.list', p.id).then((list) => Promise.all(list.filter((t) => t.unread).map((t) => invoke('threads.markRead', t.id))))
        } else setUnread(p.id, true)
      }
    },
    { label: 'Umbenennen', icon: <Pencil size={15} />, shortcut: 'R', onSelect: () => ctx.setDialog({ kind: 'renameProject', projectId: p.id }) },
    {
      label: 'Neu anordnen',
      icon: <ListOrdered size={15} />,
      disabled: p.pinned ? false : 'Nur angepinnte Projekte haben eine eigene Reihenfolge',
      onSelect: () => ctx.setDialog({ kind: 'reorderProjects' })
    },
    { label: 'Einstellungen', icon: <Settings size={15} />, shortcut: 'S', onSelect: () => ctx.setDialog({ kind: 'projectSettings', projectId: p.id }) },
    {
      label: 'Im Finder zeigen',
      icon: <FolderOpen size={15} />,
      onSelect: () => void invoke('ui.openFolder', p.path).then((ok) => !ok && toast.error('Ordner nicht gefunden: ' + p.path))
    },
    {
      label: 'Als ZIP herunterladen',
      icon: <Download size={15} />,
      onSelect: () => void act('hub.projects.downloadZip', p.id).then((path) => path && toast.success('Alle Artefakte des Projekts als ZIP gespeichert'))
    },
    {
      label: p.archived ? 'Wiederherstellen' : 'Archivieren',
      icon: p.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />,
      shortcut: 'A',
      onSelect: () => void setArchived(p, !p.archived, ctx.reloadProjects)
    },
    { kind: 'separator' },
    { label: 'Löschen', icon: <Trash2 size={15} />, danger: true, onSelect: () => ctx.setDialog({ kind: 'deleteProject', projectId: p.id }) }
  ]
}
