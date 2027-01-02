// Calm notice at the top of the project: its folder is behind the remote branch and could not be updated by itself.
// Mounting it (project opened) and coming back to the window bring the folder up to date (src/main/projects/folder-sync.ts).
import { useEffect, useState } from 'react'
import { FolderSync, X } from 'lucide-react'
import { canUpdateFolder, folderBehindText, folderReason } from '@shared/folder-state'
import { run, useApi } from '../lib/api'
import { Button, IconButton } from './ui'
import { t } from '@shared/i18n'

/** hidden: the chat is covered by maximized content; the folder is still kept up to date. */
export function FolderBehindBanner({ projectId, hidden }: { projectId: string; hidden?: boolean }) {
  const { data: state, reload } = useApi('projects.folderSync', [projectId], (e) => e.type === 'project.folder' && e.projectId === projectId)
  const [busy, setBusy] = useState(false)
  /** Closed for this state; it comes back when something changes. */
  const [closed, setClosed] = useState('')
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  if (hidden || !state || closed === JSON.stringify(state)) return null
  const update = () => {
    setBusy(true)
    void run('projects.updateFolder', projectId).finally(() => {
      setBusy(false)
      reload()
    })
  }
  return (
    <div role="status" data-testid="folder-behind" className="flex items-center gap-3 border-b border-line-soft bg-raised px-4 py-2 text-[13px]">
      <FolderSync size={14} strokeWidth={1.8} className="flex-none text-muted" />
      <span className="min-w-0 flex-1">
        <b className="font-medium">{folderBehindText(state)}</b> <span className="text-muted">{folderReason(state)}</span>
      </span>
      {canUpdateFolder(state) && (
        <Button size="sm" className="flex-none" disabled={busy} onClick={update}>
          {t('Update')}
        </Button>
      )}
      <IconButton label={t('Close hint')} className="h-7 w-7 flex-none text-muted" onClick={() => setClosed(JSON.stringify(state))}>
        <X size={14} />
      </IconButton>
    </div>
  )
}
