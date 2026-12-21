// Leiste im Thread: Dateien, die eine Harness ohne Leitstand-Werkzeuge unter .leitstand/artifacts/ abgelegt hat,
// mit einem Klick als Artefakt ins Projekt übernehmen (schon übernommen → neue Version).
import { useState } from 'react'
import { FileUp } from 'lucide-react'
import { act, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Button } from '../ui'
import { t } from '@shared/i18n'

export function WorkdirArtifactsBar({ threadId }: { threadId: string }) {
  const files = useApi('hub.artifacts.workdirList', [threadId], (e) => (e.type === 'thread.updated' && e.threadId === threadId) || e.type === 'project.updated')
  const [busy, setBusy] = useState<string | null>(null)
  const open = (files.data ?? []).filter((f) => !f.upToDate)
  if (!open.length) return null
  const adopt = async (relPath: string) => {
    setBusy(relPath)
    const a = await act('hub.artifacts.adoptWorkdir', threadId, relPath)
    setBusy(null)
    files.reload()
    if (a) toast.success(a.version > 1 ? t('“{title}” is now version {version}', { title: a.title, version: a.version }) : t('“{title}” added as an artifact', { title: a.title }))
  }
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-xs" role="group" aria-label={t('Files to add')}>
      {open.map((f) => (
        <div key={f.relPath} className="flex items-center gap-2">
          <FileUp size={13} className="flex-none text-muted" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-mono">{f.relPath.split(/[\\/]/).pop()}</span>
            <span className="text-muted"> · {f.artifactId ? t('changed since it was added') : t('in .leitstand/artifacts')}</span>
          </span>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={busy === f.relPath} onClick={() => void adopt(f.relPath)}>
            {f.artifactId ? t('Add as new version') : t('Add as artifact')}
          </Button>
        </div>
      ))}
    </div>
  )
}
