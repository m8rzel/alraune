// Shared project menu (right-click, "···" in the sidebar, cards and project header) with shortcuts like claude.ai.
import { Archive, ArchiveRestore, Download, Eye, EyeOff, FolderOpen, Laptop, ListOrdered, Pencil, Pin, PinOff, Plus, Settings, Trash2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { Project } from '@shared/types'
import { act, invoke, run } from '../lib/api'
import { getPref, PREF, setPref } from '../lib/prefs'
import { toast } from '../lib/toast'
import { askMoveSchedules } from '../lib/scheduleMove'
import type { DialogState } from '../lib/store'
import { startWithConfirm } from './handoffConfirm'
import type { MenuEntry } from './Menu'

interface Ctx {
  setDialog: (d: DialogState) => void
  reloadProjects: () => void
  /** Does the project have unread threads (from the main process)? */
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
    toast.withAction(t('“{name}” archived', { name: p.name }), t('Undo'), () => {
      void act('projects.update', p.id, { archived: false }).then(() => reload())
    })
  else toast.success(t('“{name}” restored', { name: p.name }))
}

/** Pin or unpin on this computer, also a project of another one: there it is only remembered here */
export async function togglePin(p: Project, reload: () => void): Promise<void> {
  if (p.device) await run('peers.pin', p.id, !p.pinned)
  else if (await act('projects.update', p.id, { pinned: !p.pinned })) reload()
}

const pinEntry = (p: Project, reload: () => void): MenuEntry => ({
  label: p.pinned ? t('Unpin') : t('Pin'),
  icon: p.pinned ? <PinOff size={15} /> : <Pin size={15} />,
  shortcut: 'P',
  onSelect: () => void togglePin(p, reload)
})

function readEntry(p: Project, ctx: Pick<Ctx, 'threadsUnread'>): MenuEntry {
  const unread = isProjectMarkedUnread(p.id) || !!ctx.threadsUnread
  return {
    label: unread ? t('Mark as read') : t('Mark as unread'),
    icon: unread ? <Eye size={15} /> : <EyeOff size={15} />,
    shortcut: 'U',
    onSelect: () => {
      if (unread) {
        setUnread(p.id, false)
        if (ctx.threadsUnread)
          void invoke('threads.list', p.id).then((list) => Promise.all(list.filter((th) => th.unread).map((th) => invoke('threads.markRead', th.id))))
      } else setUnread(p.id, true)
    }
  }
}

/** Project on another computer: name, folder and settings are changed there */
export function peerProjectMenuItems(p: Project, ctx: Ctx): MenuEntry[] {
  const offline = p.device?.offline ? t('{device} isn’t reachable right now', { device: p.device.name }) : false
  return [
    pinEntry(p, ctx.reloadProjects),
    readEntry(p, ctx),
    { label: t('New thread'), icon: <Plus size={15} />, disabled: offline, onSelect: () => ctx.setDialog({ kind: 'newThread', projectId: p.id }) },
    { kind: 'separator' },
    { label: t('Continue on this computer'), description: t('Moves the project here'), icon: <Laptop size={15} />, disabled: offline, onSelect: () => void bringProjectHere(p) }
  ]
}

export async function bringProjectHere(p: Project): Promise<void> {
  const moveSchedules = await askMoveSchedules(p.id, p.device?.name)
  if (moveSchedules === null) return
  if (await startWithConfirm((o) => invoke('peers.bringHere', p.id, { ...o, moveSchedules }))) toast.info(t('Fetching the project from {device} …', { device: p.device?.name ?? '' }))
}

export function projectMenuItems(p: Project, ctx: Ctx): MenuEntry[] {
  return [
    pinEntry(p, ctx.reloadProjects),
    readEntry(p, ctx),
    { label: t('Rename'), icon: <Pencil size={15} />, shortcut: 'R', onSelect: () => ctx.setDialog({ kind: 'renameProject', projectId: p.id }) },
    {
      label: t('Reorder'),
      icon: <ListOrdered size={15} />,
      disabled: p.pinned ? false : t('Only pinned projects have their own order'),
      onSelect: () => ctx.setDialog({ kind: 'reorderProjects' })
    },
    { label: t('Settings'), icon: <Settings size={15} />, shortcut: 'S', onSelect: () => ctx.setDialog({ kind: 'projectSettings', projectId: p.id }) },
    {
      label: t('Show in Finder'),
      icon: <FolderOpen size={15} />,
      onSelect: () => void invoke('ui.openFolder', p.path).then((ok) => !ok && toast.error(t('Folder not found: {path}', { path: p.path })))
    },
    {
      label: t('Download as ZIP'),
      icon: <Download size={15} />,
      onSelect: () => void act('hub.projects.downloadZip', p.id).then((path) => path && toast.success(t('All of the project’s artifacts saved as a ZIP')))
    },
    {
      label: p.archived ? t('Restore') : t('Archive'),
      icon: p.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />,
      shortcut: 'A',
      onSelect: () => void setArchived(p, !p.archived, ctx.reloadProjects)
    },
    { kind: 'separator' },
    { label: t('Delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => ctx.setDialog({ kind: 'deleteProject', projectId: p.id }) }
  ]
}
