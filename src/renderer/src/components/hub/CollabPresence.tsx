// „Gerade auch bearbeitet von …“: wer in den letzten Minuten anderswo an diesem Doc/Design geändert hat (Quelle:
// sync.collabActivity, dieselbe wie im Doc-Editor). Neu gelesen bei jedem eingetroffenen Abgleich und alle 30 s,
// damit der Hinweis nach Ablauf (2 Minuten ohne Änderung) auch ohne neues Ereignis verschwindet.
import { useEffect } from 'react'
import { Users } from 'lucide-react'
import { useApi } from '../../lib/api'
import { t } from '@shared/i18n'

export function useCollabOthers(projectId: string | null | undefined, docKey: string): string[] {
  const activity = useApi('sync.collabActivity', projectId ? [projectId] : null, (e) => e.type === 'project.updated' && e.projectId === projectId)
  const reload = activity.reload
  useEffect(() => {
    if (!projectId) return
    const timer = setInterval(() => reload(), 30_000)
    return () => clearInterval(timer)
  }, [projectId, reload])
  return [...new Set((activity.data ?? []).filter((a) => a.doc === docKey).map((a) => a.by ?? t('another device')))]
}

export function CollabPresence({ projectId, docKey }: { projectId: string | null | undefined; docKey: string }) {
  const others = useCollabOthers(projectId, docKey)
  if (!others.length) return null
  const text = t('Also being edited by {names}', { names: others.join(', ') })
  return (
    <span className="flex h-6 max-w-[260px] min-w-0 items-center gap-1 rounded-md bg-ok-bg px-1.5 text-[11.5px] text-ok" data-tip={text} role="status">
      <Users size={12} className="flex-none" />
      <span className="truncate">{text}</span>
    </span>
  )
}
