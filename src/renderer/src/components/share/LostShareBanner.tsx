// Ruhiger Hinweis oben im Projekt: Dieses Konto wurde aus dem geteilten Projekt (oder der Organisation) entfernt.
// Die lokale Kopie bleibt, wird aber nicht mehr abgeglichen. „Als eigenes Projekt behalten“ blendet den Hinweis aus.
import { useState } from 'react'
import { Unlink } from 'lucide-react'
import { useApi } from '../../lib/api'
import { Button } from '../ui'
import { onShareEvent, useShareAct } from './shareApi'
import { t } from '@shared/i18n'

export function LostShareBanner({ projectId }: { projectId: string }) {
  const lost = useApi('share.lostAccess', [projectId], onShareEvent)
  const act = useShareAct()
  const [busy, setBusy] = useState(false)
  if (!lost.data) return null
  return (
    <div role="status" className="flex items-center gap-3 border-b border-line-soft bg-raised px-4 py-2.5 text-[13px]">
      <Unlink size={14} strokeWidth={1.8} className="flex-none text-muted" />
      <span className="min-w-0 flex-1">
        <b className="font-medium">{t('No longer shared')}</b>{' '}
        <span className="text-muted">{t('– your copy stays on this device but is no longer synced.')}</span>
      </span>
      <Button
        size="sm"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void act('share.keepLocal', projectId).finally(() => {
            setBusy(false)
            lost.reload()
          })
        }}
      >
        {t('Keep as your own project')}
      </Button>
    </div>
  )
}
