// Plugins (Format von Claude Code) und Marktplätze: installieren, aus Claude Code übernehmen, je Harness und Thread schalten.
// Claude Code lädt Plugins vollständig; Codex, Gemini, OpenCode und Grok bekommen die Skills daraus.
import { useMemo, useState } from 'react'
import { ChevronDown, Download, Plus, Puzzle, RefreshCw, Search, Store, TriangleAlert, X } from 'lucide-react'
import { pluginCommandKinds, pluginRunsCommands, type MarketplaceChanges, type MarketplaceCheck, type MarketplaceEntry, type MarketplaceView, type PluginView as Plugin } from '@shared/api/hub'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { HeaderLead } from '../components/HeaderLead'
import { HarnessLogo } from '../components/HarnessLogo'
import { MenuButton } from '../components/Menu'
import { Button, Empty, Field, IconButton, inputCls, Modal, Spinner, Switch } from '../components/ui'
import { Checkbox, confirmDialog, Select } from '../components/controls'
import { act, useApi } from '../lib/api'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { PRODUCT_NAME } from '@shared/brand'

type Tab = 'installed' | 'discover' | 'marketplaces'
const TAB_LABELS: Record<Tab, string> = { installed: 'Installiert', discover: 'Entdecken', marketplaces: 'Marktplätze' }

const chip = 'rounded-md bg-hover px-1.5 text-[11px] text-text2'

function componentText(p: Plugin): string {
  const c = p.components
  const parts = [
    c.skills && `${c.skills} ${c.skills === 1 ? 'Skill' : 'Skills'}`,
    c.commands && `${c.commands} ${c.commands === 1 ? 'Befehl' : 'Befehle'}`,
    c.agents && `${c.agents} ${c.agents === 1 ? 'Agent' : 'Agents'}`,
    c.mcp && 'MCP-Server'
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'keine erkannten Teile'
}

const UPDATE_WARNING =
  'Die neue Fassung kann andere Hooks, MCP- oder LSP-Server mitbringen, die bei jedem Lauf ohne Rückfrage Befehle auf deinem Rechner ausführen. Nur aktualisieren, wenn du der Quelle vertraust.'
const HOOKS_WARNING =
  'Dieses Plugin bringt Hooks, MCP- oder LSP-Server mit: Claude Code startet deren Befehle ohne Rückfrage. Nur einschalten, wenn du der Quelle vertraust.'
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
    if (rm) for (const f of rm.failed.slice(0, 3)) toast.error(`Marktplatz „${f.name}“ nicht übernommen: ${f.reason}`)
    if (rm) for (const m of rm.imported) if (m.warning) toast.info(m.warning)
    const rp = sp.size ? await act('hub.plugins.importClaude', [...sp]) : { imported: [], failed: [] }
    setBusy(false)
    if (rp) for (const f of rp.failed.slice(0, 3)) toast.error(`„${f.name}“ nicht übernommen: ${f.reason}`)
    const n = (rm?.imported.length ?? 0) + (rp?.imported.length ?? 0)
    if (n) toast.success(`${n} übernommen`)
    if (rp?.imported.some(runsCommands)) toast.success('Plugins, die Befehle starten (Hooks, MCP, LSP), sind ausgeschaltet – zum Einschalten bestätigen')
    onDone()
  }
  const row = (key: string, checked: boolean, disabled: boolean, onChange: () => void, title: string, sub: string, problem: string | null, exists: boolean) => (
    <label key={key} className={cx('flex items-start gap-2.5 border-b border-line-soft py-2', disabled && 'opacity-70')}>
      <Checkbox className="mt-1" disabled={disabled} checked={checked} onChange={onChange} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-medium">{title}</span>
          {exists && <span className={chip}>schon da</span>}
          {problem && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">{problem}</span>}
        </div>
        {sub && <span className="line-clamp-2 text-xs text-muted">{sub}</span>}
      </div>
    </label>
  )
  return (
    <Modal
      title="Aus Claude Code übernehmen"
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy || sm.size + sp.size === 0} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {sm.size + sp.size} übernehmen
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        <p className="m-0 mb-1 text-xs text-muted">Gelesen aus ~/.claude/plugins – Claude Code bleibt unverändert. {PRODUCT_NAME} kopiert die Ordner in die eigene Bibliothek.</p>
        {(markets.loading || plugins.loading) && !markets.data && <Spinner />}
        {m.length > 0 && <h3 className="m-0 mt-2 text-[13px] font-medium text-muted">Marktplätze</h3>}
        {m.map((c) =>
          row(`m-${c.name}`, sm.has(c.name), c.exists || !!c.problem, () => flip(sm, c.name, setSelM), c.name, `${c.source} · ${c.plugins} Plugins`, c.problem, c.exists)
        )}
        {p.length > 0 && <h3 className="m-0 mt-3 text-[13px] font-medium text-muted">Installierte Plugins</h3>}
        {p.map((c) => row(`p-${c.id}`, sp.has(c.id), c.exists || !!c.problem, () => flip(sp, c.id, setSelP), c.id, c.description, c.problem, c.exists))}
        {markets.data && plugins.data && m.length + p.length === 0 && <span className="text-[13px] text-muted">In Claude Code sind keine Plugins oder Marktplätze eingerichtet.</span>}
      </div>
    </Modal>
  )
}

function AddMarketplaceDialog({ onClose, onDone }: { onClose: () => void; onDone: (m: MarketplaceView) => void }) {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    const r = await act('hub.marketplaces.add', input)
    setBusy(false)
    if (r) onDone(r)
  }
  return (
    <Modal
      title="Marktplatz hinzufügen"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy || !input.trim()} onClick={() => void add()}>
            {busy ? <Spinner /> : null} Hinzufügen
          </Button>
        </>
      }
    >
      <Field label="GitHub-Repo oder Git-Adresse" hint="z. B. anthropics/claude-plugins-official, eine https- oder SSH-Adresse (git@…). Private Repos gehen über deine Git-Anmeldung (z. B. gh auth login oder SSH-Schlüssel).">
        <input autoFocus className={inputCls} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && input.trim() && void add()} placeholder="besitzer/repo" />
      </Field>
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
      <Empty title="Noch kein Marktplatz">
        <span className="flex flex-col items-center gap-3">
          Übernimm die Marktplätze aus Claude Code oder starte mit dem offiziellen von Anthropic.
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={async () => {
              setBusy(OFFICIAL_MARKETPLACE)
              const r = await act('hub.marketplaces.add', OFFICIAL_MARKETPLACE)
              // Bei Erfolg bleibt der Knopf gesperrt, bis die neu geladene Liste diese Ansicht ersetzt
              if (!r) return setBusy(null)
              toast.success(`„${r.name}“ hinzugefügt · ${r.plugins} Plugins`)
              onMarketAdded()
            }}
          >
            {busy ? <Spinner /> : <Store size={14} />} Offiziellen Marktplatz hinzufügen
          </Button>
        </span>
      </Empty>
    )
  /** Einträge mit Befehl: den Befehl zeigen und ausdrücklich bestätigen lassen; gibt den bestätigten Befehl zurück. */
  const confirmCommand = async (e: MarketplaceEntry | undefined, verb: string): Promise<string | undefined | null> => {
    if (!e?.command) return undefined
    const ok = await confirmDialog(
      <span className="flex flex-col gap-2">
        <span>„{e.name}“ wird nicht heruntergeladen, sondern von diesem Befehl gebaut. Er läuft mit deinen Rechten auf diesem Mac:</span>
        <code className="max-h-[160px] overflow-auto rounded-md bg-hover px-2 py-1.5 font-mono text-[12px] break-all whitespace-pre-wrap">{e.command}</code>
        <span>Nur ausführen, wenn du der Quelle vertraust.</span>
      </span>,
      { title: `Befehl für „${e.name}“ ausführen?`, confirmLabel: `Ausführen und ${verb}`, danger: true }
    )
    return ok ? e.command : null
  }
  const updatePlugin = async (name: string) => {
    const p = installedPlugins.find((x) => x.id === `${name}@${market}`)
    // eingeschaltet und startet Befehle (oder Liste noch nicht geladen): neuen Code nur nach Rückfrage
    if ((!p || (runsCommands(p) && p.enabled)) && !(await confirmDialog(UPDATE_WARNING, { title: `„${name}“ aktualisieren`, confirmLabel: 'Aktualisieren' }))) return
    const cmd = await confirmCommand(cat.data?.find((x) => x.name === name), 'aktualisieren')
    if (cmd === null) return
    setBusy(name)
    const r = await act('hub.plugins.update', `${name}@${market}`, cmd)
    setBusy(null)
    if (!r) return
    cat.reload()
    onInstalled()
    if (!r.enabled && runsCommands(r)) toast.success(`„${name}“ aktualisiert – startet jetzt Befehle (${pluginCommandKinds(r.components).join(', ')}), daher ausgeschaltet`)
    else toast.success(`„${name}“ aktualisiert`)
    if (r.warning) toast.info(r.warning)
  }
  const install = async (name: string) => {
    const cmd = await confirmCommand(cat.data?.find((x) => x.name === name), 'installieren')
    if (cmd === null) return
    setBusy(name)
    const r = await act('hub.plugins.install', market, name, cmd)
    setBusy(null)
    if (!r) return
    cat.reload()
    onInstalled()
    if (runsCommands(r)) toast.success(`„${name}“ installiert – startet Befehle (${pluginCommandKinds(r.components).join(', ')}), daher noch ausgeschaltet`)
    else toast.success(`„${name}“ installiert`)
    if (r.warning) toast.info(r.warning)
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="w-[260px] flex-none">
          <Select value={market} onChange={setMarket} options={markets.map((m) => ({ value: m.name, label: m.name, description: `${m.plugins} Plugins` }))} width={260} label="Marktplatz" />
        </div>
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input className={cx(inputCls, 'pl-8')} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plugins durchsuchen" aria-label="Plugins durchsuchen" />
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
                    führt Befehl aus
                  </span>
                ) : (
                  e.sourceKind !== 'Marktplatz' && e.supported && <span className="text-[11px] text-faint">{[e.sourceKind, e.pin].filter(Boolean).join(' · ')}</span>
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
                  {busy === e.name ? <Spinner /> : <RefreshCw size={12} />} Aktualisieren
                </Button>
              ) : e.installed ? (
                <span className="text-xs text-muted">Installiert</span>
              ) : !e.supported ? (
                <span className="text-xs text-muted" title={`Quelle „${e.sourceKind}“ wird nicht unterstützt`}>
                  Nicht unterstützt
                </span>
              ) : (
                <Button size="sm" onClick={() => void install(e.name)} disabled={busy !== null}>
                  {busy === e.name ? <Spinner /> : <Download size={12} />} Installieren
                </Button>
              )}
            </div>
          </div>
        ))}
        {cat.data && items.length === 0 && <span className="py-3 text-[13px] text-muted">Nichts gefunden.</span>}
      </div>
    </div>
  )
}

const changeCount = (c: MarketplaceChanges) => c.added.length + c.removed.length + c.changed.length

/** Ergebnis der letzten Prüfung: was eine Übernahme am Katalog ändern würde. */
function CheckResult({ check }: { check: MarketplaceCheck }) {
  const [open, setOpen] = useState(false)
  const at = new Date(check.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  if (check.error) return <span className="text-xs text-danger">Prüfung um {at} fehlgeschlagen: {check.error}</span>
  const c = check.changes
  if (!c || changeCount(c) === 0) return <span className="text-xs text-faint">Aktuell · geprüft {at}</span>
  const parts = [c.added.length && `${c.added.length} neu`, c.changed.length && `${c.changed.length} geändert`, c.removed.length && `${c.removed.length} entfällt`].filter(Boolean)
  return (
    <div className="flex flex-col gap-1 text-xs">
      <button type="button" className="inline-flex w-fit items-center gap-1 text-ink2 hover:text-ink" onClick={() => setOpen(!open)} aria-expanded={open}>
        Änderungen: {parts.join(' · ')} <ChevronDown size={11} className={open ? 'rotate-180' : ''} />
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
          <li className="text-faint">Übernehmen ändert nur den Katalog; installierte Plugins aktualisierst du einzeln.</li>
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
    if (on && runsCommands(p) && !(await confirmDialog(HOOKS_WARNING, { title: `„${p.name}“ einschalten`, confirmLabel: 'Einschalten' }))) return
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
    if (!(await confirmDialog(`Plugin „${p.name}“ entfernen? Der Ordner wandert in „plugins-entfernt“ im ${PRODUCT_NAME}-Datenordner.`, { title: 'Plugin entfernen', confirmLabel: 'Entfernen', danger: true }))) return
    await act('hub.plugins.uninstall', p.id)
    list.reload()
  }
  const check = async (m: MarketplaceView) => {
    setUpdating(m.name)
    const r = await act('hub.marketplaces.check', m.name)
    setUpdating(null)
    if (r && !r.error && r.changes && changeCount(r.changes) === 0) toast.success(`„${m.name}“ ist aktuell`)
    markets.reload()
  }
  const update = async (m: MarketplaceView) => {
    setUpdating(m.name)
    const r = await act('hub.marketplaces.update', m.name)
    setUpdating(null)
    if (r) toast.success(`„${m.name}“ aktualisiert – installierte Plugins aktualisierst du einzeln unter „Entdecken“`)
    markets.reload()
  }
  const removeMarket = async (m: MarketplaceView) => {
    const info = await act('hub.marketplaces.removalInfo', m.name)
    if (!info) return
    const lines = [
      `${info.entries} ${info.entries === 1 ? 'Eintrag verschwindet' : 'Einträge verschwinden'} aus „Entdecken“.`,
      info.installed.length
        ? `Installiert und bleibt, bekommt aber keine Aktualisierung mehr: ${info.installed.slice(0, 8).join(', ')}${info.installed.length > 8 ? ` und ${info.installed.length - 8} weitere` : ''}.`
        : 'Aus diesem Marktplatz ist nichts installiert.'
    ]
    const text = (
      <span className="flex flex-col gap-2">
        <span>Marktplatz „{m.name}“ entfernen?</span>
        {lines.map((l) => (
          <span key={l}>{l}</span>
        ))}
      </span>
    )
    if (!(await confirmDialog(text, { title: 'Marktplatz entfernen', confirmLabel: 'Entfernen', danger: true }))) return
    await act('hub.marketplaces.remove', m.name)
    markets.reload()
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="title-28">Plugins</h1>
            <Button className="ml-auto" onClick={() => setImporting(true)}>
              <Download size={14} /> Aus Claude Code übernehmen
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus size={14} /> Marktplatz hinzufügen
            </Button>
          </div>
          <p className="m-0 -mt-2 text-[13px] leading-normal text-muted">
            Plugins im Format von Claude Code bündeln Skills, Befehle, Agents, Hooks, MCP- und LSP-Server. Claude Code lädt sie vollständig, Codex, Gemini, OpenCode und Grok bekommen die Skills
            daraus. Im Plus-Menü des Eingabefelds lassen sie sich je Chat abwählen.
          </p>
          <div role="tablist" aria-label="Bereich" className="flex gap-5 border-b border-line">
            {(Object.keys(TAB_LABELS) as Tab[]).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cx(
                  '-mb-px border-b-2 pt-1 pb-2.5 text-[14px] whitespace-nowrap transition-colors duration-[120ms] outline-none focus-visible:text-ink',
                  tab === t ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink'
                )}
              >
                {TAB_LABELS[t]}
                {t === 'installed' && items.length > 0 && <span className="ml-1.5 text-faint">{items.length}</span>}
              </button>
            ))}
          </div>

          {tab === 'installed' && (
            <>
              {list.loading && !list.data && <Spinner />}
              {list.data && items.length === 0 && (
                <Empty title="Noch keine Plugins" icon={<Puzzle size={18} />}>
                  Übernimm deine Plugins aus Claude Code oder installiere welche unter „Entdecken“.
                </Empty>
              )}
              <div className="-mt-2 flex flex-col">
                {items.map((p) => {
                  const off = new Set(p.offHarnesses)
                  return (
                    <div key={p.id} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                      <div className="pt-0.5">
                        <Switch checked={p.enabled} label={`${p.name} ${p.enabled ? 'ausschalten' : 'einschalten'}`} onChange={(on) => void setEnabled(p, on)} />
                      </div>
                      <div className={cx('flex min-w-0 flex-1 flex-col gap-1', !p.enabled && 'opacity-60')}>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-medium">{p.name}</span>
                          <span className={chip}>{p.marketplace}</span>
                          {p.version && <span className="text-xs text-muted">{p.version}</span>}
                          {runsCommands(p) && (
                            <span className="rounded-md bg-hover px-1.5 text-[11px] font-medium text-warn" title={HOOKS_WARNING}>
                              {pluginCommandKinds(p.components).join(' · ')}
                            </span>
                          )}
                          {p.components.skills === 0 && <span className={chip}>nur Claude Code</span>}
                          {p.missing && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">Ordner fehlt</span>}
                        </div>
                        {p.description && <span className="line-clamp-2 text-xs text-muted">{p.description}</span>}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                          <span>{componentText(p)}</span>
                          <MenuButton
                            label={`Harnesses für ${p.name}`}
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
                            {off.size === 0 ? 'Alle Harnesses' : `${HARNESS_IDS.length - off.size} von ${HARNESS_IDS.length} Harnesses`} <ChevronDown size={11} />
                          </MenuButton>
                        </div>
                      </div>
                      <IconButton label="Entfernen" onClick={() => void remove(p)}>
                        <X size={15} />
                      </IconButton>
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {tab === 'discover' && <Discover key={markets.data?.map((m) => m.name).join()} markets={markets.data ?? []} installedPlugins={items} onInstalled={list.reload} onMarketAdded={markets.reload} />}

          {tab === 'marketplaces' && (
            <div className="-mt-2 flex flex-col">
              {markets.data && markets.data.length === 0 && (
                <Empty title="Noch kein Marktplatz" icon={<Store size={18} />}>
                  Übernimm die Marktplätze aus Claude Code oder füge einen per GitHub-Repo hinzu.
                </Empty>
              )}
              {(markets.data ?? []).map((m) => (
                <div key={m.name} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium">{m.name}</span>
                      <span className={chip}>{m.origin}</span>
                      {m.missing && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">Katalog fehlt</span>}
                    </div>
                    {m.description && <span className="line-clamp-2 text-xs text-muted">{m.description}</span>}
                    <span className="truncate text-xs text-muted">
                      {m.source} · {m.plugins} Plugins
                    </span>
                    {m.check && <CheckResult check={m.check} />}
                  </div>
                  <div className="flex flex-none items-center gap-1">
                    {m.canUpdate && m.check?.changes && changeCount(m.check.changes) > 0 ? (
                      <Button size="sm" variant="primary" onClick={() => void update(m)} disabled={updating !== null}>
                        {updating === m.name ? <Spinner /> : <Download size={12} />} Übernehmen
                      </Button>
                    ) : m.canUpdate ? (
                      <Button size="sm" onClick={() => void check(m)} disabled={updating !== null} title={m.autoCheck ? 'Wird auch im Hintergrund alle 6 Stunden geprüft' : 'SSH-Quellen werden nur auf Klick geprüft'}>
                        {updating === m.name ? <Spinner /> : <RefreshCw size={12} />} Prüfen
                      </Button>
                    ) : null}
                    <IconButton label="Entfernen" onClick={() => void removeMarket(m)}>
                      <X size={15} />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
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
        <AddMarketplaceDialog
          onClose={() => setAdding(false)}
          onDone={(m) => {
            setAdding(false)
            markets.reload()
            setTab('discover')
            toast.success(`„${m.name}“ hinzugefügt · ${m.plugins} Plugins`)
          }}
        />
      )}
    </main>
  )
}
