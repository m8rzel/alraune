import { useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { HarnessInfo, RoutingRule } from '@shared/types'
import type { HarnessQuota } from '@shared/api/phase2'
import type { HarnessUserMcp } from '@shared/api/harness-mcp'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { HarnessAccounts } from '../components/HarnessAccounts'
import { HarnessConnectMenu } from '../components/HarnessConnect'
import { HarnessLoginCards } from '../components/HarnessLoginCard'
import { HarnessLogo, harnessStateLabel } from '../components/HarnessLogo'
import { RuleDialog } from '../components/RuleDialog'
import { Button, Empty, HarnessTile, IconButton, Pill, Spinner, Switch } from '../components/ui'
import { act, run, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { confirmDialog } from '../components/controls'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'

const STATE_CHIP: Record<HarnessInfo['status'], { label: string; bg: string; fg: string }> = {
  connected: { label: 'Signed in', bg: 'var(--c-ok-bg)', fg: 'var(--c-ok)' },
  not_installed: { label: 'Not installed', bg: 'var(--c-hover)', fg: 'var(--c-text2)' },
  not_logged_in: { label: 'Not signed in', bg: 'var(--c-warn-bg2)', fg: 'var(--c-warn)' },
  error: { label: 'Error', bg: 'var(--c-danger-bg2)', fg: 'var(--c-danger)' }
}

/** Custom MCP servers from the harness configuration (name and kind only; location in the tooltip). */
function UserMcpLine({ mcp }: { mcp: HarnessUserMcp | undefined }) {
  if (!mcp || (!mcp.servers.length && !mcp.errors.length)) return null
  const title = mcp.servers.map((x) => `${x.name} (${x.transport}) – ${x.origin}${x.disabled ? ` – ${t('turned off')}` : ''}`).join('\n')
  return (
    <span className="flex flex-col gap-[3px] text-xs">
      {mcp.servers.length > 0 && (
        <span className="flex flex-wrap items-center gap-1" title={title}>
          <span className="text-faint">{t('Own MCP servers:')}</span>
          {mcp.servers.map((x) => (
            <span key={`${x.origin}|${x.name}`} className={cx('rounded-[5px] border border-line px-1.5 py-px text-muted', x.disabled && 'line-through opacity-60')}>
              {x.name} <span className="text-faint">{x.transport === 'unknown' ? '?' : x.transport}</span>
            </span>
          ))}
        </span>
      )}
      {mcp.errors.map((e) => (
        <span key={e} className="truncate text-warn" title={e}>
          {t('Configuration not readable: {error}', { error: e })}
        </span>
      ))}
    </span>
  )
}

function HarnessRow({ h, first, mcp, quotas }: { h: HarnessInfo; first: boolean; mcp?: HarnessUserMcp; quotas: HarnessQuota[] | undefined }) {
  const chip = STATE_CHIP[h.status]
  const sub = [h.plan, h.version ? t('Version {v}', { v: h.version }) : null].filter(Boolean).join(' · ') || (h.status === 'not_installed' ? t('CLI not found') : '–')
  const hint =
    h.status === 'not_installed'
      ? t('Install {name} and click “Check again”.', { name: h.label })
      : h.status === 'not_logged_in'
        ? t('Not signed in – see the card below for the command.')
        : (h.detail ?? h.binaryPath ?? '')
  return (
    <div className={cx('flex flex-col', !first && 'border-t border-[#F0EEEA]')}>
      <div className="flex items-center gap-3.5 px-4 py-3.5">
        <HarnessTile harness={h.id} size={36} />
        <div className="flex w-[210px] min-w-0 flex-col gap-[3px]">
          <span className="text-[14px] font-medium">{h.label}</span>
          <span className="truncate text-[13px] text-muted">{sub}</span>
        </div>
        <div className="flex min-w-[120px] flex-1 flex-col gap-[5px]">
          <span className="selectable truncate text-xs text-muted" title={hint}>
            {hint}
          </span>
          {h.models.length > 0 && <span className="truncate text-xs text-faint">{t('Models: {list}', { list: h.models.slice(0, 4).join(', ') })}</span>}
          <UserMcpLine mcp={mcp} />
          {h.id === 'grok' && (
            <span className="text-xs text-[#B45309]">{t('Not yet tested in a real run – only picked when you choose Grok explicitly. No {product} tools at SSH and Docker locations.', { product: PRODUCT_NAME })}</span>
          )}
        </div>
        <span className="flex-none rounded-full px-[9px] py-[3px] text-xs font-medium" style={{ background: chip.bg, color: chip.fg }}>
          {h.status === 'connected' ? harnessStateLabel(h, 'connected') : t(chip.label)}
        </span>
      </div>
      <HarnessAccounts h={h} quotas={quotas} />
    </div>
  )
}

function ruleScope(r: RoutingRule, names: Map<string, string>): string {
  return r.projectId ? (names.get(r.projectId) ?? t('a project')) : t('all projects')
}

/** Settings → Harnesses: installed harnesses with sign-in, connect and login cards. Usage levels are under "Usage". */
export function HarnessView() {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const userMcp = useApi('harness.userMcp', [], (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  const [refreshing, setRefreshing] = useState(false)

  const refresh = async () => {
    setRefreshing(true)
    const res = await act('harness.refresh')
    await act('quota.refresh')
    setRefreshing(false)
    if (res) harness.reload()
    userMcp.reload()
  }

  return (
    <div className="flex flex-col gap-[22px] pt-2">
      <div className="flex items-center gap-3">
        <span className="text-[13px] text-muted">{t('Each agent runs with your own login. The coordinator picks the right one for each thread.')}</span>
        <Button className="ml-auto flex-none" disabled={refreshing} onClick={refresh}>
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} /> {t('Check again')}
        </Button>
        <HarnessConnectMenu harnesses={harness.data ?? []} onChanged={harness.reload} />
      </div>

      <section className="flex flex-col rounded-[14px] border border-line">
        {harness.loading && !harness.data && (
          <div className="flex items-center gap-2 p-4 text-[13px] text-muted">
            <Spinner /> {t('Checking installed harnesses …')}
          </div>
        )}
        {harness.missing && (
          <div className="p-4">
            <Empty title={t('Harness detection is not available yet')}>{t('Once the service is running, you’ll see Claude Code, Codex, Gemini CLI, OpenCode and Grok Build here with their login status.')}</Empty>
          </div>
        )}
        {harness.data?.map((h, i) => <HarnessRow key={h.id} h={h} first={i === 0} mcp={userMcp.data?.find((m) => m.harness === h.id)} quotas={quotas.data} />)}
      </section>

      <HarnessLoginCards />

      <button className="self-start text-[13px] text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openSettings('usage')}>
        {t('See subscription levels under Usage')}
      </button>
    </div>
  )
}

/** Settings → Routing: which harness gets which kind of task (own and detected rules, suggestions). */
export function RoutingView() {
  const s = useStore()
  const rules = useApi('routing.rules', [], (e) => e.type === 'routing.updated')
  const suggestions = useApi('routing.suggestions', [], (e) => e.type === 'routing.updated')
  const [editing, setEditing] = useState<RoutingRule | 'new' | null>(null)
  const names = new Map(s.projects.map((p) => [p.id, p.name]))
  const pending = (suggestions.data ?? []).filter((x) => x.status === 'pending')
  const reloadRouting = () => {
    rules.reload()
    suggestions.reload()
  }

  return (
    <div className="flex flex-col pt-2">
      <section className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <span className="text-[13px] text-muted">
            {t('Your rules and detected ones')}{pending.length ? ` · ${tn(pending.length, '{count} suggestion waiting', '{count} suggestions waiting')}` : ''}
          </span>
          <Button size="sm" className="ml-auto" onClick={() => setEditing('new')}>
            <Plus size={13} /> {t('New rule')}
          </Button>
        </div>
        <div className="overflow-hidden rounded-xl border border-line">
          <table className="w-full border-separate border-spacing-0 text-[13px]">
            <thead>
              <tr className="bg-[#FCFBF9] text-left text-muted">
                {[t('For'), t('With'), t('Fallback'), t('Origin'), t('Scope'), t('Hits'), t('Overridden'), ''].map((h, i) => (
                  <th key={i} className={cx('border-b border-line px-3 py-[9px] font-normal', (i === 5 || i === 6) && 'text-right')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(rules.data ?? []).map((r) => (
                <tr key={r.id} className={cx('group', !r.enabled && 'opacity-55')}>
                  <th scope="row" className="border-b border-[#F0EEEA] px-3 py-2.5 text-left font-medium">
                    {r.label ?? (TASK_KIND_LABELS[r.taskKind] ? t(TASK_KIND_LABELS[r.taskKind]) : r.taskKind)}
                    {r.match.keywords?.length ? <span className="block text-xs font-normal text-muted">{r.match.keywords.join(', ')}</span> : null}
                  </th>
                  <td className="border-b border-[#F0EEEA] px-3 py-2.5 whitespace-nowrap">
                    <span className="flex items-center gap-1.5">
                      <HarnessLogo harness={r.harness} size={20} />
                      {HARNESS_LABELS[r.harness]}
                      {r.model && <span className="text-muted"> · {r.model}</span>}
                    </span>
                  </td>
                  <td className="border-b border-[#F0EEEA] px-3 py-2.5 whitespace-nowrap text-muted">
                    {r.fallback.length ? (
                      <span className="flex items-center gap-1">
                        {r.fallback.map((f, i) => (
                          <span key={f} className="flex items-center gap-1">
                            {i > 0 && '›'}
                            <HarnessLogo harness={f} size={18} title={HARNESS_LABELS[f]} />
                          </span>
                        ))}
                      </span>
                    ) : (
                      '–'
                    )}
                  </td>
                  <td className="border-b border-[#F0EEEA] px-3 py-2.5">
                    {r.source === 'user' ? (
                      <Pill bg="var(--c-raised2)" fg="var(--c-text2)">
                        {t('By you')}
                      </Pill>
                    ) : (
                      <Pill bg="var(--c-accent-soft)" fg="var(--c-link)">
                        {t('Detected · {percent} %', { percent: Math.round(r.confidence * 100) })}
                      </Pill>
                    )}
                  </td>
                  <td className="border-b border-[#F0EEEA] px-3 py-2.5 whitespace-nowrap text-[#4A4945]">{ruleScope(r, names)}</td>
                  <td className="border-b border-[#F0EEEA] px-3 py-2.5 text-right">{r.appliedCount || t('new')}</td>
                  <td className="border-b border-[#F0EEEA] px-3 py-2.5 text-right text-muted">{r.overriddenCount ? `${r.overriddenCount}×` : '–'}</td>
                  <td className="border-b border-[#F0EEEA] px-2 py-2.5">
                    <span className="flex items-center justify-end gap-0.5">
                      <Switch
                        checked={r.enabled}
                        label={r.enabled ? t('Turn rule off') : t('Turn rule on')}
                        onChange={async (v) => {
                          if (await act('routing.saveRule', { ...r, enabled: v })) reloadRouting()
                        }}
                      />
                      <IconButton label={t('Edit')} className="ml-1 h-7 w-7" onClick={() => setEditing(r)}>
                        <Pencil size={13} />
                      </IconButton>
                      <IconButton
                        label={t('Delete')}
                        className="h-7 w-7 hover:text-[#A33A31]"
                        onClick={async () => {
                          if (!(await confirmDialog(t('Delete rule? The router then decides for new threads again.'), { title: t('Delete rule'), confirmLabel: t('Delete'), danger: true }))) return
                          if (await run('routing.deleteRule', r.id)) {
                            toast.info(t('Rule deleted'))
                            reloadRouting()
                          }
                        }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </span>
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row" className="px-3 py-2.5 text-left font-normal text-muted">
                  {t('Everything else')}
                </th>
                <td className="px-3 py-2.5 whitespace-nowrap text-muted">Claude Code</td>
                <td className="px-3 py-2.5 text-muted">–</td>
                <td className="px-3 py-2.5 text-muted">{t('Default')}</td>
                <td className="px-3 py-2.5 text-muted">–</td>
                <td colSpan={3} />
              </tr>
            </tbody>
          </table>
        </div>
        {rules.missing && <span className="text-xs text-muted">{t('Routing is not available yet – rules appear once the service is running.')}</span>}
        {pending.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-[#E6D3A8] bg-[#FFFBF0] p-3.5">
            <b className="text-[13px] font-medium">{t('Suggestions waiting · {count}', { count: pending.length })}</b>
            {pending.map((sg) => (
              <div key={sg.id} className="flex flex-wrap items-center gap-3 border-t border-[#F1E3BE] pt-2 text-[13px] first-of-type:border-0">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span>
                    {sg.rule.label ?? (TASK_KIND_LABELS[sg.rule.taskKind] ? t(TASK_KIND_LABELS[sg.rule.taskKind]) : sg.rule.taskKind)} → <HarnessLogo harness={sg.rule.harness} size={16} className="inline-flex align-[-3px]" /> <b className="font-medium">{HARNESS_LABELS[sg.rule.harness]}</b>
                    {sg.rule.fallback.length ? `, ${t('then {list}', { list: sg.rule.fallback.map((f) => HARNESS_LABELS[f]).join(', ') })}` : ''}
                  </span>
                  <span className="text-xs text-muted">{sg.evidence}</span>
                </span>
                <Button size="sm" variant="primary" onClick={async () => (await act('routing.acceptSuggestion', sg.id)) && reloadRouting()}>
                  {t('Save')}
                </Button>
                <Button size="sm" variant="ghost" onClick={async () => (await run('routing.rejectSuggestion', sg.id)) && reloadRouting()}>
                  {t('No')}
                </Button>
              </div>
            ))}
          </div>
        )}
        <span className="text-xs leading-normal text-muted">{t('Detected rules get weaker when you often override them. The coordinator then asks whether they still apply.')}</span>
      </section>
      {editing && <RuleDialog rule={editing === 'new' ? undefined : editing} defaultProjectId={null} onClose={() => setEditing(null)} onSaved={reloadRouting} />}
    </div>
  )
}
