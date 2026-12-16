import { X } from 'lucide-react'
import { act, useApi } from '../../lib/api'

/** Dauerhafte App-Erlaubnisse eines Projekts (App-Steuerung per Bedienungshilfen), mit Entziehen. */
export function AppGrants({ projectId }: { projectId: string }) {
  const grants = useApi('appControl.grants', [projectId], (e) => e.type === 'decision.updated' && e.projectId === projectId)
  const status = useApi('appControl.status', [])
  return (
    <div className="flex flex-col gap-1.5 border-t border-[#F0EEEA] pt-2.5">
      <span className="text-[13px] font-medium">Apps auf diesem Mac</span>
      <span className="text-xs text-muted">
        Dauerhaft erlaubt für dieses Projekt.
        {status.data && !status.data.trusted ? ' Die Bedienungshilfen-Berechtigung fehlt noch – bis dahin wird jede App-Steuerung abgelehnt.' : ''}
      </span>
      {(grants.data ?? []).length === 0 && <span className="text-xs text-faint">Noch keine App dauerhaft erlaubt.</span>}
      {(grants.data ?? []).map((g) => (
        <span key={g.app} className="flex items-center gap-2 text-xs">
          <span className="rounded-md bg-[#F3F1EC] px-1.5 py-[1px] text-[#4A4945]">{g.label}</span>
          <span className="truncate font-mono text-[11px] text-faint">{g.app}</span>
          <button
            className="ml-auto text-muted hover:text-[#A33A31]"
            title={`${g.label} entziehen`}
            aria-label={`${g.label} entziehen`}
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
