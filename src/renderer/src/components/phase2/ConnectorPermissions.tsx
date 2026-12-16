// Rechte für Connector-Werkzeuge in diesem Projekt: je Connector fragen / immer erlauben / ablehnen,
// auf Wunsch je Werkzeug abweichend. Gespeichert in den Projekt-Rechten (allowTools/denyTools, mcp__<connector>[__<werkzeug>]).
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ProjectPermissions } from '@shared/api/phase2'
import { type ConnectorToolPolicy, connectorPolicy, toolOverrides, withConnectorPolicy } from '@shared/connector-policy'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'

const OPTIONS: { id: ConnectorToolPolicy; label: string }[] = [
  { id: 'ask', label: 'Fragen' },
  { id: 'allow', label: 'Immer erlauben' },
  { id: 'deny', label: 'Ablehnen' }
]

function Segmented({ value, onChange, inherit }: { value: ConnectorToolPolicy | null; onChange: (v: ConnectorToolPolicy | null) => void; inherit?: string }) {
  const opts: { id: ConnectorToolPolicy | null; label: string }[] = inherit ? [{ id: null, label: inherit }, ...OPTIONS] : OPTIONS
  return (
    <span className="ml-auto flex flex-none rounded-lg bg-[#F3F1EC] p-0.5">
      {opts.map((o) => (
        <button
          key={o.id ?? 'inherit'}
          onClick={() => o.id !== value && onChange(o.id)}
          className={cx('h-[24px] rounded-md px-2 text-xs', value === o.id ? 'bg-white font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-muted hover:text-ink')}
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}

export function ConnectorPermissions({ perms, onSave }: { perms: ProjectPermissions; onSave: (patch: Partial<ProjectPermissions>) => void }) {
  const connectors = useApi('hub.connectors.list', [])
  const [open, setOpen] = useState<string | null>(null)
  const list = connectors.data ?? []
  const set = (server: string, tool: string | null, policy: ConnectorToolPolicy | null) => onSave(withConnectorPolicy(perms, server, tool, policy))
  return (
    <div className="flex flex-col gap-1.5 border-t border-[#F0EEEA] pt-2.5">
      <span className="text-[13px] font-medium">Connector-Werkzeuge</span>
      <span className="text-xs text-muted">Was Threads in diesem Projekt mit den Werkzeugen deiner Connectors dürfen. „Fragen“ zeigt eine Rechte-Karte (Claude Code, OpenCode).</span>
      {connectors.data && list.length === 0 && <span className="text-xs text-faint">Noch keine Connectors eingetragen.</span>}
      {list.map((c) => {
        const pol = connectorPolicy(perms, c.name).policy
        const overrides = toolOverrides(perms, c.name)
        const tools = [...new Set([...c.tools, ...Object.keys(overrides)])].sort()
        const n = Object.keys(overrides).length
        return (
          <div key={c.id} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-xs">
              <button className="flex min-w-0 items-center gap-1 text-left" onClick={() => setOpen(open === c.id ? null : c.id)} disabled={tools.length === 0} title={tools.length ? 'Werkzeuge einzeln' : 'Werkzeuge unbekannt – Connector prüfen'}>
                {tools.length > 0 ? open === c.id ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="w-3" />}
                <span className="truncate rounded-md bg-[#F3F1EC] px-1.5 py-[1px] font-mono text-[#4A4945]">{c.name}</span>
                {!c.enabled && <span className="text-faint">aus</span>}
                {n > 0 && <span className="text-muted">{n} abweichend</span>}
              </button>
              <Segmented value={pol} onChange={(v) => set(c.name, null, v ?? 'ask')} />
            </div>
            {open === c.id &&
              tools.map((t) => (
                <div key={t} className="flex items-center gap-2 pl-5 text-xs">
                  <span className="min-w-0 truncate font-mono text-[#4A4945]" title={t}>
                    {t}
                  </span>
                  <Segmented value={overrides[t] ?? null} inherit="Wie Connector" onChange={(v) => set(c.name, t, v)} />
                </div>
              ))}
          </div>
        )
      })}
    </div>
  )
}
