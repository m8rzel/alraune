// Plugins (Format von Claude Code) und Marktplätze: installieren, aus Claude Code übernehmen, je Harness und Thread schalten.
// Claude Code lädt Plugins vollständig; Codex, Gemini, OpenCode und Grok bekommen die Skills daraus.
import { useMemo, useState } from 'react'
import { ChevronDown, Download, Plus, Puzzle, RefreshCw, Search, Store, TriangleAlert, X } from 'lucide-react'
import { pluginCommandKinds, pluginRunsCommands, type MarketplaceChanges, type MarketplaceCheck, type MarketplaceEntry, type MarketplaceView, type PluginView as Plugin } from '@shared/api/hub'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { AddSourceDialog, sourceCounts } from '../components/hub/SourcesSection'
import { HarnessLogo } from '../components/HarnessLogo'
import { MenuButton } from '../components/Menu'
import { Button, Empty, Field, IconButton, inputCls, Modal, Spinner, Switch } from '../components/ui'
import { Checkbox, confirmDialog, Select } from '../components/controls'
import { act, useApi } from '../lib/api'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { PRODUCT_NAME } from '@shared/brand'
import { localeTag, t, tn } from '@shared/i18n'

type Tab = 'installed' | 'discover' | 'marketplaces'
const TAB_LABELS: Record<Tab, string> = { installed: 'Installed', discover: 'Discover', marketplaces: 'Sources' }

const chip = 'rounded-md bg-hover px-1.5 text-[11px] text-text2'

function componentText(p: Plugin): string {
  const c = p.components
  const parts = [
    c.skills && tn(c.skills, '{count} skill', '{count} skills'),
    c.commands && tn(c.commands, '{count} command', '{count} commands'),
    c.agents && tn(c.agents, '{count} agent', '{count} agents'),
    c.mcp && t('MCP server')
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : t('no recognized parts')
}

const UPDATE_WARNING =
  'The new version may bring other hooks, MCP or LSP servers that run commands on your computer on every run without asking. Only update if you trust the source.'
const HOOKS_WARNING =
  'This plugin brings hooks, MCP or LSP servers: Claude Code starts their commands without asking. Only turn it on if you trust the source.'
const runsCommands = (p: Plugin) => pluginRunsCommands(p.components)

function ImportClaudeDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const markets = useApi('hub.marketplaces.scanClaude', [])
  const plugins = useApi('hub.plugins.scanClaude', [])
  const [selM, setSelM] = useState<Set<string> | null>(null)
  const [selP, setSelP] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)
  const m = markets.data ?? []
  const p = plugins.data ?? []
  const sm = selM ?? new Set(m.filter((c) => !c.exists && !c.problem).map((c) => c.name))
  const sp = selP ?? new Set(p.filter((c) => !c.exists && !c.problem).map((c) => c.id))
  const flip = (s: Set<string>, k: string, set: (s: Set<string>) => void) => {
    const n = new Set(s)
    if (n.has(k)) n.delete(k)
    else n.add(k)
    set(n)
  }
  const apply = async () => {
    setBusy(true)
    const rm = sm.size ? await act('hub.marketplaces.importClaude', [...sm]) : { imported: [], failed: [] }
    if (rm) for (const f of rm.failed.slice(0, 3)) toast.error(t('Marketplace “{name}” not imported: {reason}', { name: f.name, reason: f.reason }))
    if (rm) for (const m of rm.imported) if (m.warning) toast.info(m.warning)
    const rp = sp.size ? await act('hub.plugins.importClaude', [...sp]) : { imported: [], failed: [] }
    setBusy(false)
    if (rp) for (const f of rp.failed.slice(0, 3)) toast.error(t('“{name}” not imported: {reason}', { name: f.name, reason: f.reason }))
    const n = (rm?.imported.length ?? 0) + (rp?.imported.length ?? 0)
    if (n) toast.success(t('{count} imported', { count: n }))
    if (rp?.imported.some(runsCommands)) toast.success(t('Plugins that start commands (hooks, MCP, LSP) are turned off – confirm to turn them on'))
    onDone()
  }
  const row = (key: string, checked: boolean, disabled: boolean, onChange: () => void, title: string, sub: string, problem: string | null, exists: boolean) => (
    <label key={key} className={cx('flex items-start gap-2.5 border-b border-line-soft py-2', disabled && 'opacity-70')}>
      <Checkbox className="mt-1" disabled={disabled} checked={checked} onChange={onChange} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-medium">{title}</span>
          {exists && <span className={chip}>{t('already there')}</span>}
          {problem && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">{problem}</span>}
        </div>
        {sub && <span className="line-clamp-2 text-xs text-muted">{sub}</span>}
      </div>
    </label>
  )
  return (
    <Modal
      title={t('Import from Claude Code')}
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || sm.size + sp.size === 0} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {t('Import {count}', { count: sm.size + sp.size })}
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        <p className="m-0 mb-1 text-xs text-muted">{t('Read from ~/.claude/plugins – Claude Code stays unchanged. {product} copies the folders into its own library.', { product: PRODUCT_NAME })}</p>
        {(markets.loading || plugins.loading) && !markets.data && <Spinner />}
        {m.length > 0 && <h3 className="m-0 mt-2 text-[13px] font-medium text-muted">{t('Marketplaces')}</h3>}
        {m.map((c) =>
          row(`m-${c.name}`, sm.has(c.name), c.exists || !!c.problem, () => flip(sm, c.name, setSelM), c.name, `${c.source} · ${tn(c.plugins, '{count} plugin', '{count} plugins')}`, c.problem, c.exists)
        )}
        {p.length > 0 && <h3 className="m-0 mt-3 text-[13px] font-medium text-muted">{t('Installed plugins')}</h3>}
        {p.map((c) => row(`p-${c.id}`, sp.has(c.id), c.exists || !!c.problem, () => flip(sp, c.id, setSelP), c.id, c.description, c.problem, c.exists))}
        {markets.data && plugins.data && m.length + p.length === 0 && <span className="text-[13px] text-muted">{t('No plugins or marketplaces are set up in Claude Code.')}</span>}
      </div>
    </Modal>
  )
}

const OFFICIAL_MARKETPLACE = 'anthropics/claude-plugins-official'

function Discover({
  markets,
  installedPlugins,
  onInstalled,
  onMarketAdded
}: {
  markets: MarketplaceView[]
  installedPlugins: Plugin[]
  onInstalled: () => void
  onMarketAdded: () => void
}) {
  const [market, setMarket] = useState(markets[0]?.name ?? '')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const cat = useApi('hub.marketplaces.catalog', market ? [market] : null)
  const items = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (cat.data ?? []).filter((e) => !s || `${e.name} ${e.description} ${e.category ?? ''}`.toLowerCase().includes(s))
  }, [cat.data, q])
  if (!markets.length)
    return (
      <Empty title={t('No marketplace yet')}>
        <span className="flex flex-col items-center gap-3">
          {t('Import the marketplaces from Claude Code or start with the official one from Anthropic.')}
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={async () => {
              setBusy(OFFICIAL_MARKETPLACE)
              const r = await act('hub.marketplaces.add', OFFICIAL_MARKETPLACE)
              // Bei Erfolg bleibt der Knopf gesperrt, bis die neu geladene Liste diese Ansicht ersetzt
              if (!r) return setBusy(null)
              toast.success(t('“{name}” added · {plugins}', { name: r.name, plugins: tn(r.plugins, '{count} plugin', '{count} plugins') }))
              onMarketAdded()
            }}
          >
            {busy ? <Spinner /> : <Store size={14} />} {t('Add official marketplace')}
          </Button>
        </span>
      </Empty>
    )
  /** Einträge mit Befehl: den Befehl zeigen und ausdrücklich bestätigen lassen; gibt den bestätigten Befehl zurück. */
  const confirmCommand = async (e: MarketplaceEntry | undefined, verb: 'update' | 'install'): Promise<string | undefined | null> => {
    if (!e?.command) return undefined
    const ok = await confirmDialog(
      <span className="flex flex-col gap-2">
        <span>{t('“{name}” isn’t downloaded but built by this command. It runs with your permissions on this Mac:', { name: e.name })}</span>
        <code className="max-h-[160px] overflow-auto rounded-md bg-hover px-2 py-1.5 font-mono text-[12px] break-all whitespace-pre-wrap">{e.command}</code>
        <span>{t('Only run it if you trust the source.')}</span>
      </span>,
      { title: t('Run the command for “{name}”?', { name: e.name }), confirmLabel: verb === 'update' ? t('Run and update') : t('Run and install'), danger: true }
    )
    return ok ? e.command : null
  }
  const updatePlugin = async (name: string) => {
    const p = installedPlugins.find((x) => x.id === `${name}@${market}`)
    // eingeschaltet und startet Befehle (oder Liste noch nicht geladen): neuen Code nur nach Rückfrage
    if ((!p || (runsCommands(p) && p.enabled)) && !(await confirmDialog(t(UPDATE_WARNING), { title: t('Update “{name}”', { name }), confirmLabel: t('Update') }))) return
    const cmd = await confirmCommand(cat.data?.find((x) => x.name === name), 'update')
    if (cmd === null) return
    setBusy(name)
    const r = await act('hub.plugins.update', `${name}@${market}`, cmd)
    setBusy(null)
    if (!r) return
    cat.reload()
    onInstalled()
    if (!r.enabled && runsCommands(r)) toast.success(t('“{name}” updated – now starts commands ({kinds}), so it’s turned off', { name, kinds: pluginCommandKinds(r.components).join(', ') }))
    else toast.success(t('“{name}” updated', { name }))
    if (r.warning) toast.info(r.warning)
  }
  const install = async (name: string) => {
    const cmd = await confirmCommand(cat.data?.find((x) => x.name === name), 'install')
    if (cmd === null) return
    setBusy(name)
    const r = await act('hub.plugins.install', market, name, cmd)
    setBusy(null)
    if (!r) return
    cat.reload()
    onInstalled()
    if (runsCommands(r)) toast.success(t('“{name}” installed – starts commands ({kinds}), so it’s still turned off', { name, kinds: pluginCommandKinds(r.components).join(', ') }))
    else toast.success(t('“{name}” installed', { name }))
    if (r.warning) toast.info(r.warning)
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="w-[260px] flex-none">
          <Select value={market} onChange={setMarket} options={markets.map((m) => ({ value: m.name, label: m.name, description: tn(m.plugins, '{count} plugin', '{count} plugins') }))} width={260} label={t('Marketplace')} />
        </div>
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input className={cx(inputCls, 'pl-8')} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search plugins')} aria-label={t('Search plugins')} />
        </div>
      </div>
      {cat.loading && !cat.data && <Spinner />}
      <div className="flex flex-col">
        {items.map((e) => (
          <div key={e.name} className="flex items-start gap-3 border-b border-line-soft py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-medium">{e.name}</span>
                {e.category && <span className={chip}>{e.category}</span>}
                {e.author && <span className="text-xs text-muted">{e.author}</span>}
                {e.command ? (
                  <span className="rounded-md bg-hover px-1.5 text-[11px] font-medium text-warn" title={e.command}>
                    {t('runs a command')}
                  </span>
                ) : (
                  e.sourceKind !== 'Marktplatz' && e.sourceKind !== 'Marketplace' && e.supported && <span className="text-[11px] text-faint">{[t(e.sourceKind), e.pin].filter(Boolean).join(' · ')}</span>
                )}
              </div>
              {e.description && <span className="line-clamp-2 text-xs text-muted">{e.description}</span>}
              {e.nameWarning && (
                <span className="flex items-start gap-1 text-xs text-muted">
                  <TriangleAlert size={12} className="mt-px flex-none text-wait" />
                  {e.nameWarning}
                </span>
              )}
            </div>
            <div className="flex-none">
              {e.installed && e.updateAvailable ? (
                <Button size="sm" onClick={() => void updatePlugin(e.name)} disabled={busy !== null} title={`${e.updateAvailable.from ?? '–'} → ${e.updateAvailable.to ?? '–'}`}>
                  {busy === e.name ? <Spinner /> : <RefreshCw size={12} />} {t('Update')}
                </Button>
              ) : e.installed ? (
                <span className="text-xs text-muted">{t('Installed')}</span>
              ) : !e.supported ? (
                <span className="text-xs text-muted" title={t('Source “{kind}” is not supported', { kind: t(e.sourceKind) })}>
                  {t('Not supported')}
                </span>
              ) : (
                <Button size="sm" onClick={() => void install(e.name)} disabled={busy !== null}>
                  {busy === e.name ? <Spinner /> : <Download size={12} />} {t('Install')}
                </Button>
              )}
            </div>
          </div>
        ))}
        {cat.data && items.length === 0 && <span className="py-3 text-[13px] text-muted">{t('Nothing found.')}</span>}
      </div>
    </div>
  )
}

const changeCount = (c: MarketplaceChanges) => c.added.length + c.removed.length + c.changed.length

/** Ergebnis der letzten Prüfung: was eine Übernahme am Katalog ändern würde. */
function CheckResult({ check }: { check: MarketplaceCheck }) {
  const [open, setOpen] = useState(false)
  const at = new Date(check.at).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
  if (check.error) return <span className="text-xs text-danger">{t('Check at {time} failed: {error}', { time: at, error: check.error })}</span>
  const c = check.changes
  if (!c || changeCount(c) === 0) return <span className="text-xs text-faint">{t('Up to date · checked {time}', { time: at })}</span>
  const parts = [c.added.length && t('{count} new', { count: c.added.length }), c.changed.length && t('{count} changed', { count: c.changed.length }), c.removed.length && t('{count} removed', { count: c.removed.length })].filter(Boolean)
  return (
    <div className="flex flex-col gap-1 text-xs">
      <button type="button" className="inline-flex w-fit items-center gap-1 text-ink2 hover:text-ink" onClick={() => setOpen(!open)} aria-expanded={open}>
        {t('Changes: {list}', { list: parts.join(' · ') })} <ChevronDown size={11} className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-muted">
          {c.added.map((n) => (
            <li key={`a${n}`}>+ {n}</li>
          ))}
          {c.changed.map((x) => (
            <li key={`c${x.name}`}>
              ~ {x.name}
              {(x.from || x.to) && x.from !== x.to ? ` (${x.from ?? '–'} → ${x.to ?? '–'})` : ''}
            </li>
          ))}
          {c.removed.map((n) => (
            <li key={`r${n}`}>− {n}</li>
          ))}
          <li className="text-faint">{t('Applying only changes the catalog; you update installed plugins one by one.')}</li>
        </ul>
      )}
    </div>
  )
}

export function PluginsView() {
  const list = useApi('hub.plugins.list', [])
  const markets = useApi('hub.marketplaces.list', [], (e) => e.type === 'marketplaces.updated')
  const [tab, setTab] = useState<Tab>('installed')
  const [importing, setImporting] = useState(false)
  const [adding, setAdding] = useState(false)
  const [updating, setUpdating] = useState<string | null>(null)
  const items = list.data ?? []

  const setEnabled = async (p: Plugin, on: boolean) => {
    if (on && runsCommands(p) && !(await confirmDialog(t(HOOKS_WARNING), { title: t('Turn on “{name}”', { name: p.name }), confirmLabel: t('Turn on') }))) return
    await act('hub.plugins.setEnabled', p.id, on)
    list.reload()
  }
  const setHarness = (p: Plugin, h: string, on: boolean) => {
    const off = new Set(p.offHarnesses)
    if (on) off.delete(h)
    else off.add(h)
    void act('hub.plugins.setOffHarnesses', p.id, [...off]).then(list.reload)
  }
  const remove = async (p: Plugin) => {
    if (!(await confirmDialog(t('Remove plugin “{name}”? The folder moves to “plugins-entfernt” in the {product} data folder.', { name: p.name, product: PRODUCT_NAME }), { title: t('Remove plugin'), confirmLabel: t('Remove'), danger: true }))) return
    await act('hub.plugins.uninstall', p.id)
    list.reload()
  }
  const check = async (m: MarketplaceView) => {
    setUpdating(m.name)
    const r = await act('hub.marketplaces.check', m.name)
    setUpdating(null)
    if (r && !r.error && r.changes && changeCount(r.changes) === 0) toast.success(t('“{name}” is up to date', { name: m.name }))
    markets.reload()
  }
  const update = async (m: MarketplaceView) => {
    setUpdating(m.name)
    const r = await act('hub.marketplaces.update', m.name)
    setUpdating(null)
    if (r) toast.success(t('“{name}” updated – you update installed plugins one by one under “Discover”', { name: m.name }))
    markets.reload()
  }
  const removeMarket = async (m: MarketplaceView) => {
    const info = await act('hub.marketplaces.removalInfo', m.name)
    if (!info) return
    const lines = [
      tn(info.entries, '{count} entry disappears from “Discover”.', '{count} entries disappear from “Discover”.'),
      info.installed.length
        ? info.installed.length > 8
          ? t('Installed and stays, but gets no more updates: {list} and {more} more.', { list: info.installed.slice(0, 8).join(', '), more: info.installed.length - 8 })
          : t('Installed and stays, but gets no more updates: {list}.', { list: info.installed.join(', ') })
        : t('Nothing from this marketplace is installed.')
    ]
    const text = (
      <span className="flex flex-col gap-2">
        <span>{t('Remove marketplace “{name}”?', { name: m.name })}</span>
        {lines.map((l) => (
          <span key={l}>{l}</span>
        ))}
      </span>
    )
    if (!(await confirmDialog(text, { title: t('Remove marketplace'), confirmLabel: t('Remove'), danger: true }))) return
    await act('hub.marketplaces.remove', m.name)
    markets.reload()
  }

  return (
    <div className="flex flex-col gap-[22px] pt-2">
          <div className="flex items-center gap-3">
            <Button className="ml-auto" onClick={() => setImporting(true)}>
              <Download size={14} /> {t('Import from Claude Code')}
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus size={14} /> {t('Add source')}
            </Button>
          </div>
          <p className="m-0 -mt-2 text-[13px] leading-normal text-muted">
            {t('Plugins in the Claude Code format bundle skills, commands, agents, hooks, MCP and LSP servers. Claude Code loads them fully; Codex, Gemini, OpenCode and Grok get their skills. You can turn them off per chat in the composer’s plus menu.')}
          </p>
          <div role="tablist" aria-label={t('Section')} className="flex gap-5 border-b border-line">
            {(Object.keys(TAB_LABELS) as Tab[]).map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={cx(
                  '-mb-px border-b-2 pt-1 pb-2.5 text-[14px] whitespace-nowrap transition-colors duration-[120ms] outline-none focus-visible:text-ink',
                  tab === k ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink'
                )}
              >
                {t(TAB_LABELS[k])}
                {k === 'installed' && items.length > 0 && <span className="ml-1.5 text-faint">{items.length}</span>}
              </button>
            ))}
          </div>

          {tab === 'installed' && (
            <>
              {list.loading && !list.data && <Spinner />}
              {list.data && items.length === 0 && (
                <Empty title={t('No plugins yet')} icon={<Puzzle size={18} />}>
                  {t('Import your plugins from Claude Code or install some under “Discover”.')}
                </Empty>
              )}
              <div className="-mt-2 flex flex-col">
                {items.map((p) => {
                  const off = new Set(p.offHarnesses)
                  return (
                    <div key={p.id} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                      <div className="pt-0.5">
                        <Switch checked={p.enabled} label={p.enabled ? t('Turn off {name}', { name: p.name }) : t('Turn on {name}', { name: p.name })} onChange={(on) => void setEnabled(p, on)} />
                      </div>
                      <div className={cx('flex min-w-0 flex-1 flex-col gap-1', !p.enabled && 'opacity-60')}>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-medium">{p.name}</span>
                          <span className={chip}>{p.marketplace}</span>
                          {p.version && <span className="text-xs text-muted">{p.version}</span>}
                          {runsCommands(p) && (
                            <span className="rounded-md bg-hover px-1.5 text-[11px] font-medium text-warn" title={t(HOOKS_WARNING)}>
                              {pluginCommandKinds(p.components).join(' · ')}
                            </span>
                          )}
                          {p.components.skills === 0 && <span className={chip}>{t('Claude Code only')}</span>}
                          {p.missing && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">{t('Folder missing')}</span>}
                        </div>
                        {p.description && <span className="line-clamp-2 text-xs text-muted">{p.description}</span>}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                          <span>{componentText(p)}</span>
                          <MenuButton
                            label={t('Harnesses for {name}', { name: p.name })}
                            placement="bottom-start"
                            width={220}
                            className="inline-flex items-center gap-1 hover:text-ink"
                            items={() =>
                              HARNESS_IDS.map((h) => ({
                                id: h,
                                label: HARNESS_LABELS[h],
                                icon: <HarnessLogo harness={h} size={16} />,
                                checked: !off.has(h),
                                keepOpen: true,
                                onSelect: () => setHarness(p, h, off.has(h))
                              }))
                            }
                          >
                            {off.size === 0 ? t('All harnesses') : t('{on} of {total} harnesses', { on: HARNESS_IDS.length - off.size, total: HARNESS_IDS.length })} <ChevronDown size={11} />
                          </MenuButton>
                        </div>
                      </div>
                      <IconButton label={t('Remove')} onClick={() => void remove(p)}>
                        <X size={15} />
                      </IconButton>
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {tab === 'discover' && <Discover key={markets.data?.map((m) => m.name).join()} markets={(markets.data ?? []).filter((m) => m.plugins > 0 || m.missing)} installedPlugins={items} onInstalled={list.reload} onMarketAdded={markets.reload} />}

          {tab === 'marketplaces' && (
            <div className="-mt-2 flex flex-col">
              {markets.data && markets.data.length === 0 && (
                <Empty title={t('No source yet')} icon={<Store size={18} />}>
                  {t('Import the marketplaces from Claude Code or add a source via a GitHub repo – with plugins, skills or connectors.')}
                </Empty>
              )}
              {(markets.data ?? []).map((m) => (
                <div key={m.name} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium">{m.name}</span>
                      <span className={chip}>{m.origin}</span>
                      {m.missing && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">{t('Catalog missing')}</span>}
                    </div>
                    {m.description && <span className="line-clamp-2 text-xs text-muted">{m.description}</span>}
                    <span className="truncate text-xs text-muted">
                      {m.source} · {sourceCounts(m)}
                    </span>
                    {m.check && <CheckResult check={m.check} />}
                  </div>
                  <div className="flex flex-none items-center gap-1">
                    {m.canUpdate && m.check?.changes && changeCount(m.check.changes) > 0 ? (
                      <Button size="sm" variant="primary" onClick={() => void update(m)} disabled={updating !== null}>
                        {updating === m.name ? <Spinner /> : <Download size={12} />} {t('Apply')}
                      </Button>
                    ) : m.canUpdate ? (
                      <Button size="sm" onClick={() => void check(m)} disabled={updating !== null} title={m.autoCheck ? t('Also checked in the background every 6 hours') : t('SSH sources are only checked on click')}>
                        {updating === m.name ? <Spinner /> : <RefreshCw size={12} />} {t('Check')}
                      </Button>
                    ) : null}
                    <IconButton label={t('Remove')} onClick={() => void removeMarket(m)}>
                      <X size={15} />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          )}
      {importing && (
        <ImportClaudeDialog
          onClose={() => setImporting(false)}
          onDone={() => {
            setImporting(false)
            list.reload()
            markets.reload()
          }}
        />
      )}
      {adding && (
        <AddSourceDialog
          onClose={() => setAdding(false)}
          onDone={(m) => {
            setAdding(false)
            markets.reload()
            if (m.plugins > 0) setTab('discover')
            toast.success(t('“{name}” added · {plugins}', { name: m.name, plugins: sourceCounts(m) }))
          }}
        />
      )}
    </div>
  )
}
