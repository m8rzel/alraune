// Settings → General: default folder for projects of this device.
import { FolderOpen } from 'lucide-react'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { Button } from '../ui'

export function ProjectsDirSetting() {
  const dir = useApi('projects.defaultDir', [])
  const path = dir.data?.path ?? null
  const save = async (next: string | null) => {
    if (await act('projects.setDefaultDir', next)) dir.reload()
  }
  return (
    <div className="flex max-w-[520px] flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {path ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-text2" title={path}>
            {path}
          </span>
        ) : (
          <span className="min-w-0 flex-1 text-[13px] text-muted">{dir.data ? t('Automatic: projects from other devices keep their place there') : '…'}</span>
        )}
        <Button
          size="sm"
          onClick={async () => {
            const picked = await act('projects.pickFolder')
            if (picked) await save(picked)
          }}
        >
          <FolderOpen size={13} /> {path ? t('Change') : t('Choose')}
        </Button>
        {path && (
          <Button size="sm" variant="ghost" onClick={() => void save(null)}>
            {t('Reset')}
          </Button>
        )}
      </div>
      {dir.data?.missing && <span className="text-[12.5px] text-muted">{t('This folder is missing right now. Until it is back, the automatic choice applies.')}</span>}
    </div>
  )
}
