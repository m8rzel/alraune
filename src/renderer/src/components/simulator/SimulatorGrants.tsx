import { X } from 'lucide-react'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'

/** Lasting simulator permissions of a project, revocable (counterpart of AppGrants). */
export function SimulatorGrants({ projectId }: { projectId: string }) {
  const grants = useApi('sim.grants', [projectId], (e) => e.type === 'decision.updated' && e.projectId === projectId)
  if (window.leitstand?.platform !== 'darwin') return null
  return (
    <div className="flex flex-col gap-1.5 border-t border-line-soft pt-2.5">
      <span className="text-[13px] font-medium">{t('iPhone simulators')}</span>
      <span className="text-xs text-muted">{t('Always allowed for this project. Revoking applies from the next step of the agent.')}</span>
      {(grants.data ?? []).length === 0 && <span className="text-xs text-faint">{t('No simulator always allowed yet.')}</span>}
      {(grants.data ?? []).map((g) => (
        <span key={g.udid} className="flex items-center gap-2 text-xs">
          <span className="rounded-md bg-raised2 px-1.5 py-[1px] text-text2">{g.label}</span>
          <button
            className="ml-auto text-muted hover:text-danger"
            title={t('Revoke {app}', { app: g.label })}
            aria-label={t('Revoke {app}', { app: g.label })}
            onClick={async () => {
              await act('sim.revokeGrant', projectId, g.udid)
              grants.reload()
            }}
          >
            <X size={13} />
          </button>
        </span>
      ))}
    </div>
  )
}
