import { X } from 'lucide-react'
import { act, useApi } from '../../lib/api'
import { t } from '@shared/i18n'

/** Dauerhafte App-Erlaubnisse eines Projekts (App-Steuerung per Bedienungshilfen), mit Entziehen. */
export function AppGrants({ projectId }: { projectId: string }) {
  const grants = useApi('appControl.grants', [projectId], (e) => e.type === 'decision.updated' && e.projectId === projectId)
  const status = useApi('appControl.status', [])
  return (
    <div className="flex flex-col gap-1.5 border-t border-[#F0EEEA] pt-2.5">
      <span className="text-[13px] font-medium">{t('Apps on this Mac')}</span>
      <span className="text-xs text-muted">
        {status.data && !status.data.trusted
          ? t('Always allowed for this project. The Accessibility permission is still missing – until then any app control is denied.')
          : t('Always allowed for this project.')}
      </span>
      {(grants.data ?? []).length === 0 && <span className="text-xs text-faint">{t('No app always allowed yet.')}</span>}
      {(grants.data ?? []).map((g) => (
        <span key={g.app} className="flex items-center gap-2 text-xs">
          <span className="rounded-md bg-[#F3F1EC] px-1.5 py-[1px] text-[#4A4945]">{g.label}</span>
          <span className="truncate font-mono text-[11px] text-faint">{g.app}</span>
          <button
            className="ml-auto text-muted hover:text-[#A33A31]"
            title={t('Revoke {app}', { app: g.label })}
            aria-label={t('Revoke {app}', { app: g.label })}
            onClick={async () => {
              await act('appControl.revokeGrant', projectId, g.app)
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
