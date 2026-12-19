import { useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { HarnessInfo, RoutingRule } from '@shared/types'
import type { HarnessUserMcp } from '@shared/api/harness-mcp'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { HeaderLead } from '../components/HeaderLead'
import { HarnessConnectMenu } from '../components/HarnessConnect'
import { HarnessLoginCards } from '../components/HarnessLoginCard'
import { HarnessLogo, harnessStateLabel } from '../components/HarnessLogo'
import { RuleDialog } from '../components/RuleDialog'
import { QuotaPanel } from '../components/phase2/QuotaPanel'
import { Button, Empty, HarnessTile, IconButton, Pill, Spinner, Switch } from '../components/ui'
import { act, run, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { confirmDialog } from '../components/controls'
import { PRODUCT_NAME } from '@shared/brand'

const STATE_CHIP: Record<HarnessInfo['status'], { label: string; bg: string; fg: string }> = {
  connected: { label: 'Angemeldet', bg: 'var(--c-ok-bg)', fg: 'var(--c-ok)' },
  not_installed: { label: 'Nicht installiert', bg: 'var(--c-hover)', fg: 'var(--c-text2)' },
  not_logged_in: { label: 'Nicht angemeldet', bg: 'var(--c-warn-bg2)', fg: 'var(--c-warn)' },
  error: { label: 'Fehler', bg: 'var(--c-danger-bg2)', fg: 'var(--c-danger)' }
}

/** Eigene MCP-Server aus der Konfiguration der Harness (nur Name und Art; Fundort im Tooltip). */
function UserMcpLine({ mcp }: { mcp: HarnessUserMcp | undefined }) {
  if (!mcp || (!mcp.servers.length && !mcp.errors.length)) return null
  const title = mcp.servers.map((x) => `${x.name} (${x.transport}) – ${x.origin}${x.disabled ? ' – abgeschaltet' : ''}`).join('\n')
  return (
    <span className="flex flex-col gap-[3px] text-xs">
      {mcp.servers.length > 0 && (
        <span className="flex flex-wrap items-center gap-1" title={title}>
          <span className="text-faint">Eigene MCP-Server:</span>
          {mcp.servers.map((x) => (
            <span key={`${x.origin}|${x.name}`} className={cx('rounded-[5px] border border-line px-1.5 py-px text-muted', x.disabled && 'line-through opacity-60')}>
              {x.name} <span className="text-faint">{x.transport === 'unknown' ? '?' : x.transport}</span>
            </span>
          ))}
        </span>
      )}
      {mcp.errors.map((e) => (
        <span key={e} className="truncate text-warn" title={e}>
          Konfiguration nicht lesbar: {e}
        </span>
      ))}
    </span>
  )
}

function HarnessRow({ h, first, mcp }: { h: HarnessInfo; first: boolean; mcp?: HarnessUserMcp }) {
  const chip = STATE_CHIP[h.status]
  const sub = [h.plan, h.version ? `Version ${h.version}` : null].filter(Boolean).join(' · ') || (h.status === 'not_installed' ? 'CLI nicht gefunden' : '–')
  const hint =
    h.status === 'not_installed'
      ? `Installiere die ${h.label} und starte „Neu prüfen“.`
      : h.status === 'not_logged_in'
        ? `Nicht angemeldet – Befehl siehe Karte unten.`
        : (h.detail ?? h.binaryPath ?? '')
  return (
    <div className={cx('flex items-center gap-3.5 px-4 py-3.5', !first && 'border-t border-[#F0EEEA]')}>
      <HarnessTile harness={h.id} size={36} />
      <div className="flex w-[210px] min-w-0 flex-col gap-[3px]">
        <span className="text-[14px] font-medium">{h.label}</span>
        <span className="truncate text-[13px] text-muted">{sub}</span>
      </div>
      <div className="flex min-w-[120px] flex-1 flex-col gap-[5px]">
        <span className="selectable truncate text-xs text-muted" title={hint}>
          {hint}
        </span>
        {h.models.length > 0 && <span className="truncate text-xs text-faint">Modelle: {h.models.slice(0, 4).join(', ')}</span>}
        <UserMcpLine mcp={mcp} />
        {h.id === 'grok' && (
          <span className="text-xs text-[#B45309]">Noch nicht im echten Lauf geprüft – wird nur gewählt, wenn du Grok ausdrücklich nimmst. An SSH- und Docker-Orten ohne {PRODUCT_NAME}-Werkzeuge.</span>
        )}
      </div>
      <span className="flex-none rounded-full px-[9px] py-[3px] text-xs font-medium" style={{ background: chip.bg, color: chip.fg }}>
        {h.status === 'connected' ? harnessStateLabel(h, 'connected') : chip.label}
      </span>
    </div>
  )
}

function ruleScope(r: RoutingRule, names: Map<string, string>): string {
  return r.projectId ? (names.get(r.projectId) ?? 'ein Projekt') : 'alle Projekte'
}

export function HarnessView() {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const userMcp = useApi('harness.userMcp', [], (e) => e.type === 'harness.updated')
  const rules = useApi('routing.rules', [], (e) => e.type === 'routing.updated')
  const suggestions = useApi('routing.suggestions', [], (e) => e.type === 'routing.updated')
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const [editing, setEditing] = useState<RoutingRule | 'new' | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const names = new Map(s.projects.map((p) => [p.id, p.name]))
  const pending = (suggestions.data ?? []).filter((x) => x.status === 'pending')

  const refresh = async () => {
    setRefreshing(true)
    const res = await act('harness.refresh')
    await act('quota.refresh')
    setRefreshing(false)
    if (res) harness.reload()
    userMcp.reload()
  }
  const reloadRouting = () => {
    rules.reload()
    suggestions.reload()
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[960px] flex-col gap-[26px] px-8 pt-2 pb-10">
          <div className="flex items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <h1 className="title-28">Harnesses &amp; Abos</h1>
              <span className="text-[14px] text-muted">Jeder Agent läuft mit deinem eigenen Login. Der Koordinator wählt pro Thread den passenden.</span>
            </div>
            <Button className="ml-auto" disabled={refreshing} onClick={refresh}>
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} /> Neu prüfen
            </Button>
            <HarnessConnectMenu harnesses={harness.data ?? []} onChanged={harness.reload} />
          </div>

          <section className="flex flex-col rounded-[14px] border border-line">
            {harness.loading && !harness.data && (
              <div className="flex items-center gap-2 p-4 text-[13px] text-muted">
                <Spinner /> Prüfe installierte Harnesses …
              </div>
            )}
            {harness.missing && (
              <div className="p-4">
                <Empty title="Harness-Erkennung ist noch nicht verfügbar">Sobald der Dienst läuft, siehst du hier Claude Code, Codex, Gemini CLI, OpenCode und Grok Build mit Login-Status.</Empty>
              </div>
            )}
            {harness.data?.map((h, i) => <HarnessRow key={h.id} h={h} first={i === 0} mcp={userMcp.data?.find((m) => m.harness === h.id)} />)}
          </section>

          <HarnessLoginCards />

          <QuotaPanel />

          <section className="flex flex-col gap-2.5">
            <div className="flex items-baseline gap-2">
              <h2 className="m-0 text-[15px] font-medium">Routing</h2>
              <span className="text-[13px] text-muted">
                Regeln von dir und erkannte{pending.length ? ` · ${pending.length} ${pending.length === 1 ? 'Vorschlag wartet' : 'Vorschläge warten'}` : ''}
              </span>
              <Button size="sm" className="ml-auto" onClick={() => setEditing('new')}>
                <Plus size={13} /> Neue Regel
              </Button>
            </div>
            <div className="overflow-hidden rounded-xl border border-line">
              <table className="w-full border-separate border-spacing-0 text-[13px]">
                <thead>
                  <tr className="bg-[#FCFBF9] text-left text-muted">
                    {['Wofür', 'Womit', 'Ausweich', 'Herkunft', 'Gültigkeit', 'Treffer', 'Überstimmt', ''].map((h, i) => (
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
                        {r.label ?? TASK_KIND_LABELS[r.taskKind] ?? r.taskKind}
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
                            Von dir
                          </Pill>
                        ) : (
                          <Pill bg="var(--c-accent-soft)" fg="var(--c-link)">
                            Erkannt · {Math.round(r.confidence * 100)} %
                          </Pill>
                        )}
                      </td>
                      <td className="border-b border-[#F0EEEA] px-3 py-2.5 whitespace-nowrap text-[#4A4945]">{ruleScope(r, names)}</td>
                      <td className="border-b border-[#F0EEEA] px-3 py-2.5 text-right">{r.appliedCount || 'neu'}</td>
                      <td className="border-b border-[#F0EEEA] px-3 py-2.5 text-right text-muted">{r.overriddenCount ? `${r.overriddenCount}×` : '–'}</td>
                      <td className="border-b border-[#F0EEEA] px-2 py-2.5">
                        <span className="flex items-center justify-end gap-0.5">
                          <Switch
                            checked={r.enabled}
                            label={r.enabled ? 'Regel ausschalten' : 'Regel einschalten'}
                            onChange={async (v) => {
                              if (await act('routing.saveRule', { ...r, enabled: v })) reloadRouting()
                            }}
                          />
                          <IconButton label="Bearbeiten" className="ml-1 h-7 w-7" onClick={() => setEditing(r)}>
                            <Pencil size={13} />
                          </IconButton>
                          <IconButton
                            label="Löschen"
                            className="h-7 w-7 hover:text-[#A33A31]"
                            onClick={async () => {
                              if (!(await confirmDialog('Regel löschen? Neue Threads entscheidet dann wieder der Router.', { title: 'Regel löschen', confirmLabel: 'Löschen', danger: true }))) return
                              if (await run('routing.deleteRule', r.id)) {
                                toast.info('Regel gelöscht')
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
                      Alles andere
                    </th>
                    <td className="px-3 py-2.5 whitespace-nowrap text-muted">Claude Code</td>
                    <td className="px-3 py-2.5 text-muted">–</td>
                    <td className="px-3 py-2.5 text-muted">Standard</td>
                    <td className="px-3 py-2.5 text-muted">–</td>
                    <td colSpan={3} />
                  </tr>
                </tbody>
              </table>
            </div>
            {rules.missing && <span className="text-xs text-muted">Das Routing ist noch nicht verfügbar – Regeln erscheinen, sobald der Dienst läuft.</span>}
            {pending.length > 0 && (
              <div className="flex flex-col gap-2 rounded-xl border border-[#E6D3A8] bg-[#FFFBF0] p-3.5">
                <b className="text-[13px] font-medium">Vorschläge warten · {pending.length}</b>
                {pending.map((sg) => (
                  <div key={sg.id} className="flex flex-wrap items-center gap-3 border-t border-[#F1E3BE] pt-2 text-[13px] first-of-type:border-0">
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span>
                        {sg.rule.label ?? TASK_KIND_LABELS[sg.rule.taskKind] ?? sg.rule.taskKind} → <HarnessLogo harness={sg.rule.harness} size={16} className="inline-flex align-[-3px]" /> <b className="font-medium">{HARNESS_LABELS[sg.rule.harness]}</b>
                        {sg.rule.fallback.length ? `, dann ${sg.rule.fallback.map((f) => HARNESS_LABELS[f]).join(', ')}` : ''}
                      </span>
                      <span className="text-xs text-muted">{sg.evidence}</span>
                    </span>
                    <Button size="sm" variant="primary" onClick={async () => (await act('routing.acceptSuggestion', sg.id)) && reloadRouting()}>
                      Speichern
                    </Button>
                    <Button size="sm" variant="ghost" onClick={async () => (await run('routing.rejectSuggestion', sg.id)) && reloadRouting()}>
                      Nein
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <span className="text-xs leading-normal text-muted">Erkannte Regeln werden schwächer, wenn du sie oft überstimmst. Dann fragt der Koordinator nach, ob sie noch stimmen.</span>
          </section>

          <section className="flex flex-col gap-2.5">
            <div className="flex items-baseline gap-2">
              <h2 className="m-0 text-[15px] font-medium">Geräte</h2>
              <span className="text-[13px] text-muted">über dein Tailnet</span>
              <button className="ml-auto text-xs text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => void act('devices.refresh').then((r) => r && devices.reload())}>
                Neu suchen
              </button>
            </div>
            {devices.missing && <Empty title="Geräte sind noch nicht verfügbar">{PRODUCT_NAME} findet andere Geräte über Tailscale, sobald der Dienst läuft.</Empty>}
            {devices.data && devices.data.length === 0 && <Empty title="Keine Geräte gefunden">Ist Tailscale verbunden? Dann tauchen hier alle Geräte mit {PRODUCT_NAME} auf.</Empty>}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5">
              {devices.data?.map((d) => {
                const color = d.isSelf || (d.online && d.leitstandRunning) ? 'var(--c-run)' : d.online ? 'var(--c-wait)' : 'var(--c-line3)'
                return (
                  <div key={d.id} className="flex flex-col gap-2 rounded-xl border border-line p-3.5">
                    <span className="flex items-center gap-2 text-[14px] font-medium">
                      <span className="h-[7px] w-[7px] rounded-full" style={{ background: color }} />
                      {d.name}
                      <span className="ml-auto text-xs font-normal text-muted">{d.isSelf ? 'dieses Gerät' : d.online ? (d.leitstandRunning ? `${PRODUCT_NAME} läuft` : 'online') : 'offline'}</span>
                    </span>
                    <span className="flex flex-wrap gap-1.5 text-xs">
                      {[d.hostname, d.tailscaleIp, d.os].filter(Boolean).map((x) => (
                        <span key={x} className="rounded-md bg-[#F3F1EC] px-2 py-[3px] font-mono text-[11px]">
                          {x}
                        </span>
                      ))}
                    </span>
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </div>
      {editing && <RuleDialog rule={editing === 'new' ? undefined : editing} defaultProjectId={null} onClose={() => setEditing(null)} onSaved={reloadRouting} />}
    </main>
  )
}
