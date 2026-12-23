// Permissions for connector tools in this project: per connector ask / always allow / deny,
// optionally different per tool. Stored in the project permissions (allowTools/denyTools, mcp__<connector>[__<tool>]).
import { connectorTitle } from '@shared/connector-accounts'
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ProjectPermissions } from '@shared/api/phase2'
import { type ConnectorToolPolicy, connectorPolicy, toolOverrides, withConnectorPolicy } from '@shared/connector-policy'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { t } from '@shared/i18n'

const OPTIONS: { id: ConnectorToolPolicy; label: string }[] = [
  { id: 'ask', label: 'Ask' },
  { id: 'allow', label: 'Always allow' },
  { id: 'deny', label: 'Deny' }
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
          {o.id === null ? o.label : t(o.label)}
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
      <span className="text-[13px] font-medium">{t('Connector tools')}</span>
      <span className="text-xs text-muted">{t('What threads in this project may do with your connectors’ tools. “Ask” shows a permission card (Claude Code, OpenCode).')}</span>
      {connectors.data && list.length === 0 && <span className="text-xs text-faint">{t('No connectors added yet.')}</span>}
      {list.map((c) => {
        const pol = connectorPolicy(perms, c.name).policy
        const overrides = toolOverrides(perms, c.name)
        const tools = [...new Set([...c.tools, ...Object.keys(overrides)])].sort()
        const n = Object.keys(overrides).length
        return (
          <div key={c.id} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-xs">
              <button className="flex min-w-0 items-center gap-1 text-left" onClick={() => setOpen(open === c.id ? null : c.id)} disabled={tools.length === 0} title={tools.length ? t('Tools one by one') : t('Tools unknown – check the connector')}>
                {tools.length > 0 ? open === c.id ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="w-3" />}
                <span className="truncate rounded-md bg-[#F3F1EC] px-1.5 py-[1px] font-mono text-[#4A4945]">{connectorTitle(c)}</span>
                {!c.enabled && <span className="text-faint">{t('off')}</span>}
                {n > 0 && <span className="text-muted">{t('{n} differ', { n })}</span>}
              </button>
              <Segmented value={pol} onChange={(v) => set(c.name, null, v ?? 'ask')} />
            </div>
            {open === c.id &&
              tools.map((tool) => (
                <div key={tool} className="flex items-center gap-2 pl-5 text-xs">
                  <span className="min-w-0 truncate font-mono text-[#4A4945]" title={tool}>
                    {tool}
                  </span>
                  <Segmented value={overrides[tool] ?? null} inherit={t('Like connector')} onChange={(v) => set(c.name, tool, v)} />
                </div>
              ))}
          </div>
        )
      })}
    </div>
  )
}
