// Connectors: eigene MCP-Server (http oder stdio), gelten für alle Harnesses. Werte nur maskiert, nie zurückgelesen.
import { useEffect, useState } from 'react'
import { BadgeCheck, ChevronRight, Download, KeyRound, LayoutGrid, LogOut, Pencil, Plug, Plus, RefreshCw, X } from 'lucide-react'
import { MAX_CONNECTOR_HEADERS, type ConnectorClientMode, type ConnectorImportCandidate, type ConnectorInput, type ConnectorScope, type ConnectorView as Connector } from '@shared/api/hub'
import { INBOX_PROJECT_ID } from '@shared/types'
import { HeaderLead } from '../components/HeaderLead'
import { selectCls } from '../components/hub/ImportDialog'
import { CatalogDialog } from '../components/hub/CatalogDialog'
import { ConnectorTools } from '../components/hub/ConnectorTools'
import { Button, Empty, Field, IconButton, inputCls, Modal, Spinner, Switch } from '../components/ui'
import { act, invoke, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { ProjectConnectors } from '../components/project/ProjectIntegrations'
import { cx, relTime } from '../lib/format'
import { toast } from '../lib/toast'
import { Checkbox, confirmDialog, Radio, RadioGroup, Select } from '../components/controls'
import { SourcesSection } from '../components/hub/SourcesSection'
import { PRODUCT_NAME } from '@shared/brand'

interface EntryDraft {
  key: string
  /** leer + hasValue = alten Wert behalten */
  value: string
  hasValue: boolean
}

function splitArgs(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}
const joinArgs = (args: string[]) => args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')

function EntryEditor({ label, keyPlaceholder, entries, onChange, max }: { label: string; keyPlaceholder: string; entries: EntryDraft[]; onChange: (e: EntryDraft[]) => void; max?: number }) {
  const update = (i: number, patch: Partial<EntryDraft>) => onChange(entries.map((e, j) => (j === i ? { ...e, ...patch } : e)))
  return (
    <div className="flex flex-col gap-1.5 text-[13px]">
      <span className="font-medium text-ink2">{label}</span>
      {entries.map((e, i) => (
        <div key={i} className="flex gap-2">
          <div className="w-[40%] flex-none">
            <input aria-label="Name" className={inputCls} placeholder={keyPlaceholder} value={e.key} onChange={(ev) => update(i, { key: ev.target.value })} />
          </div>
          <input
            aria-label="Wert"
            type="password"
            autoComplete="off"
            className={inputCls}
            placeholder={e.hasValue ? '•••••• (unverändert)' : 'Wert'}
            value={e.value}
            onChange={(ev) => update(i, { value: ev.target.value })}
          />
          <IconButton label="Entfernen" className="h-9 w-9 flex-none" onClick={() => onChange(entries.filter((_, j) => j !== i))}>
            <X size={14} />
          </IconButton>
        </div>
      ))}
      <button
        className="self-start text-xs text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink disabled:cursor-default disabled:no-underline disabled:opacity-60"
        disabled={max !== undefined && entries.length >= max}
        title={max !== undefined && entries.length >= max ? `Höchstens ${max}` : undefined}
        onClick={() => onChange([...entries, { key: '', value: '', hasValue: false }])}
      >
        + Eintrag
      </button>
      <span className="text-xs text-muted">Werte werden verschlüsselt im Schlüsselbund-Schutz gespeichert und nie angezeigt.</span>
    </div>
  )
}

type Transport = Connector['transport']

/** Anmeldung wie in Claude: keine, bei Bedarf (Knopf „Anmelden“) oder gleich nach dem Speichern. */
type SignInMode = 'none' | 'onDemand' | 'now'

function ConnectorDialog({ initial, onClose, onSaved }: { initial: Connector | null; onClose: () => void; onSaved: (c: Connector, signInNow: boolean) => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [transport, setTransport] = useState<Transport>(initial?.transport ?? 'http')
  // Entfernter Server: Transport steht unter „Erweitert“; solange nicht von Hand gewählt, entscheidet die Adresse (/sse → SSE)
  const [transportPicked, setTransportPicked] = useState(!!initial)
  const web = transport !== 'stdio'
  const [url, setUrl] = useState(initial?.url ?? '')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [args, setArgs] = useState(joinArgs(initial?.args ?? []))
  const [headers, setHeaders] = useState<EntryDraft[]>((initial?.headers ?? []).map((h) => ({ key: h.key, value: '', hasValue: h.hasValue })))
  const [env, setEnv] = useState<EntryDraft[]>((initial?.env ?? []).map((h) => ({ key: h.key, value: '', hasValue: h.hasValue })))
  const [signInMode, setSignInMode] = useState<SignInMode>(initial?.auth === 'oauth' ? 'onDemand' : 'none')
  const auth = signInMode === 'none' ? 'none' : 'oauth'
  const [clientMode, setClientMode] = useState<ConnectorClientMode>(initial?.oauth?.clientMode ?? 'auto')
  const [metaUrl, setMetaUrl] = useState('')
  const [metaUrlLoaded, setMetaUrlLoaded] = useState('')
  useEffect(() => {
    void invoke('hub.connectors.clientMetadataUrl').then((u) => (setMetaUrl(u), setMetaUrlLoaded(u))).catch(() => undefined)
  }, [])
  const [clientId, setClientId] = useState(initial?.oauth?.clientId ?? '')
  // leer = gespeichertes Secret behalten; „clearSecret“ löscht es
  const [clientSecret, setClientSecret] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  // Wie in Claude: Name und Adresse vorn, Anmeldung und Kopfzeilen unter „Erweiterte Einstellungen“
  const [advanced, setAdvanced] = useState(!!initial && (initial.auth === 'oauth' || initial.headers.length > 0))
  const [scope, setScope] = useState<ConnectorScope>(initial?.scope ?? 'all')
  const [onlyIn, setOnlyIn] = useState<string[]>(initial?.onlyIn ?? [])
  const [busy, setBusy] = useState(false)
  const onUrl = (v: string) => {
    setUrl(v)
    if (!transportPicked && transport !== 'stdio') setTransport(/\/sse\/?(\?.*)?$/i.test(v.trim()) ? 'sse' : 'http')
  }
  const own = clientMode === 'own'
  const oauthHeader = auth === 'oauth' && transport === 'http' && headers.some((h) => h.key.trim().toLowerCase() === 'authorization')
  const toInput = (list: EntryDraft[]) => list.filter((e) => e.key.trim()).map((e) => ({ key: e.key.trim(), value: e.value ? e.value : null }))
  const submit = async () => {
    const input: ConnectorInput = {
      id: initial?.id,
      name: name.trim(),
      transport,
      url: web ? url : null,
      command: transport === 'stdio' ? command : null,
      args: transport === 'stdio' ? splitArgs(args) : [],
      headers: web ? toInput(headers) : [],
      env: transport === 'stdio' ? toInput(env) : [],
      auth: transport === 'http' ? auth : 'none',
      oauthClientMode: transport === 'http' && auth === 'oauth' ? clientMode : undefined,
      oauthClientId: transport === 'http' && auth === 'oauth' && own ? clientId.trim() || null : null,
      oauthClientSecret: transport === 'http' && auth === 'oauth' && own && clientId.trim() ? (clientSecret.trim() ? clientSecret.trim() : clearSecret ? null : undefined) : null
    }
    setBusy(true)
    // Adresse der veröffentlichten Identität gilt für alle Connectors
    if (transport === 'http' && auth === 'oauth' && clientMode === 'published' && metaUrl.trim() !== metaUrlLoaded) {
      if ((await act('hub.connectors.setClientMetadataUrl', metaUrl.trim())) === undefined) return setBusy(false)
    }
    const saved = await act('hub.connectors.save', input)
    if (!saved) return setBusy(false)
    // „Ohne Projekt“ gibt es erst nach dem ersten Chat – bei Auswahl jetzt anlegen
    if (scope === 'only' && onlyIn.includes(INBOX_PROJECT_ID)) await invoke('inbox.ensure').catch(() => undefined)
    const scoped = await act('hub.connectors.setScope', saved.id, scope, scope === 'only' ? onlyIn : [])
    if (!scoped) return setBusy(false)
    // gleich prüfen, damit der Status stimmt
    const checked = await act('hub.connectors.check', saved.id)
    setBusy(false)
    // „Jetzt anmelden“, oder die Anmeldung war da und ist durch geänderte Einstellungen weg: gleich neu verbinden
    const reconnect = saved.auth === 'oauth' && !saved.oauth?.signedIn && (signInMode === 'now' || !!initial?.oauth?.signedIn)
    onSaved(checked ?? saved, reconnect)
  }
  return (
    <Modal
      title={initial ? `Connector „${initial.name}“ bearbeiten` : 'Connector hinzufügen'}
      onClose={onClose}
      width={580}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            variant="primary"
            disabled={busy || !name.trim() || (web ? !url.trim() : !command.trim()) || (scope === 'only' && onlyIn.length === 0) || oauthHeader || (auth === 'oauth' && own && !clientId.trim())}
            onClick={() => void submit()}
          >
            {busy ? <Spinner /> : null} Speichern und prüfen
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex gap-3">
          <Field label="Name" hint="Kleinbuchstaben, Ziffern, - und _">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. linear" />
          </Field>
          <Field label="Verbindung">
            <Select
              label="Verbindung"
              value={web ? 'web' : 'stdio'}
              onChange={(v) => setTransport(v === 'stdio' ? 'stdio' : /\/sse\/?(\?.*)?$/i.test(url.trim()) && !transportPicked ? 'sse' : 'http')}
              options={[
                { value: 'web', label: 'Entfernter Server (URL)' },
                { value: 'stdio', label: 'Lokaler Befehl (stdio)' }
              ]}
            />
          </Field>
        </div>
        {web ? (
          <>
            <Field label="URL" hint={transport === 'sse' ? `${PRODUCT_NAME} verbindet sich selbst und reicht den Server an jede Harness weiter.` : undefined}>
              <input className={inputCls} value={url} onChange={(e) => onUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" />
            </Field>
            <button
              type="button"
              aria-expanded={advanced}
              onClick={() => setAdvanced((v) => !v)}
              className="flex items-center gap-1 self-start rounded-md text-[13px] font-medium text-text2 hover:text-ink"
            >
              <ChevronRight size={14} className={cx('transition-transform', advanced && 'rotate-90')} /> Erweiterte Einstellungen
            </button>
            {advanced && (
              <Field label="Transport" hint={transportPicked ? undefined : 'Automatisch nach der Adresse: endet sie auf /sse, wird SSE genutzt.'}>
                <Select
                  label="Transport"
                  value={transport}
                  onChange={(v) => (setTransport(v), setTransportPicked(true))}
                  options={[
                    { value: 'http' as Transport, label: 'Streamable HTTP' },
                    { value: 'sse' as Transport, label: 'SSE (älterer Server)' }
                  ]}
                />
              </Field>
            )}
            {advanced && transport === 'http' && (
              <>
                <Field
                  label="Anmeldung"
                  hint={
                    signInMode === 'now'
                      ? 'Nach dem Speichern öffnet sich die Anmeldung in deinem Browser.'
                      : signInMode === 'onDemand'
                        ? 'Anmelden, sobald der Server es verlangt – über „Anmelden“ beim Connector.'
                        : 'Ohne Anmeldung bzw. mit Zugang über Kopfzeilen (z. B. API-Token).'
                  }
                >
                  <Select
                    label="Anmeldung"
                    value={signInMode}
                    onChange={setSignInMode}
                    options={[
                      { value: 'now' as SignInMode, label: 'Jetzt anmelden (OAuth)' },
                      { value: 'onDemand' as SignInMode, label: 'Bei Bedarf anmelden (OAuth)' },
                      { value: 'none' as SignInMode, label: 'Keine Anmeldung' }
                    ]}
                  />
                </Field>
                {auth === 'oauth' && (
                  <Field
                    label="OAuth-Client"
                    hint={
                      clientMode === 'auto'
                        ? 'Reihenfolge der MCP-Spezifikation: veröffentlichte Identität (falls eingestellt und vom Server angenommen), sonst automatische Registrierung.'
                        : clientMode === 'published'
                          ? `${PRODUCT_NAME} meldet sich mit der Adresse eines Client-Dokuments an, das du selbst bereitstellst. Gilt für alle Connectors.`
                          : clientMode === 'dynamic'
                            ? 'Der Anbieter legt bei der ersten Anmeldung einen Client an.'
                            : 'Client beim Anbieter selbst angelegt. Weiterleitung dort eintragen: http://127.0.0.1:33418/callback'
                    }
                  >
                    <Select
                      label="OAuth-Client"
                      value={clientMode}
                      onChange={setClientMode}
                      options={[
                        { value: 'auto' as ConnectorClientMode, label: 'Automatisch' },
                        { value: 'published' as ConnectorClientMode, label: 'Veröffentlichte Identität' },
                        { value: 'dynamic' as ConnectorClientMode, label: 'Automatisch registrieren' },
                        { value: 'own' as ConnectorClientMode, label: 'Eigener Client' }
                      ]}
                    />
                  </Field>
                )}
                {auth === 'oauth' && clientMode === 'published' && (
                  <Field label="Adresse des Client-Dokuments" hint="https mit Pfad. Leer = dieser Schritt wird übersprungen; es wird nichts veröffentlicht.">
                    <input className={inputCls} value={metaUrl} onChange={(e) => setMetaUrl(e.target.value)} placeholder="https://example.com/alraune/client.json" />
                  </Field>
                )}
                {auth === 'oauth' && own && (
                  <div className="flex gap-3">
                    <Field label="OAuth-Client-ID">
                      <input className={inputCls} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="vom Anbieter" />
                    </Field>
                    <Field
                      label="OAuth-Client-Secret (optional)"
                      hint={initial?.oauth?.hasClientSecret && !clearSecret ? 'Gespeichert – leer lassen, um es zu behalten.' : 'Nur für vertrauliche Clients; wird verschlüsselt gespeichert.'}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          autoComplete="off"
                          className={inputCls}
                          value={clientSecret}
                          disabled={!clientId.trim()}
                          onChange={(e) => setClientSecret(e.target.value)}
                          placeholder={initial?.oauth?.hasClientSecret && !clearSecret ? '••••••••' : clientId.trim() ? '' : 'erst Client-ID eintragen'}
                        />
                        {initial?.oauth?.hasClientSecret && !clearSecret && (
                          <IconButton label="Gespeichertes Secret löschen" onClick={() => (setClearSecret(true), setClientSecret(''))}>
                            <X size={14} />
                          </IconButton>
                        )}
                      </div>
                    </Field>
                  </div>
                )}
              </>
            )}
            {advanced && (
              <>
                <EntryEditor label="Kopfzeilen" keyPlaceholder={auth === 'oauth' && transport === 'http' ? 'X-Api-Version' : 'Authorization'} entries={headers} onChange={setHeaders} max={MAX_CONNECTOR_HEADERS} />
                {oauthHeader && <span className="-mt-2 text-xs text-danger">Mit OAuth setzt die Anmeldung „Authorization“ – diese Kopfzeile bitte entfernen.</span>}
              </>
            )}
          </>
        ) : (
          <>
            <div className="flex gap-3">
              <Field label="Befehl">
                <input className={inputCls} value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
              </Field>
              <Field label="Argumente" hint='Leerzeichen trennen, "…" fasst zusammen'>
                <input className={inputCls} value={args} onChange={(e) => setArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-everything" />
              </Field>
            </div>
            <EntryEditor label="Umgebungsvariablen" keyPlaceholder="API_KEY" entries={env} onChange={setEnv} />
          </>
        )}
        <ScopeEditor scope={scope} onlyIn={onlyIn} onScope={setScope} onOnlyIn={setOnlyIn} />
      </div>
    </Modal>
  )
}

/** Gilt für: alle Projekte oder nur ausgewählte (inkl. „Ohne Projekt“ für Chats). Abschalten je Projekt geht in den Projekt-Einstellungen. */
function ScopeEditor({ scope, onlyIn, onScope, onOnlyIn }: { scope: ConnectorScope; onlyIn: string[]; onScope: (s: ConnectorScope) => void; onOnlyIn: (ids: string[]) => void }) {
  const s = useStore()
  const targets = [{ id: INBOX_PROJECT_ID, name: 'Ohne Projekt (Chats)' }, ...s.projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name }))]
  const toggle = (id: string, on: boolean) => onOnlyIn(on ? [...new Set([...onlyIn, id])] : onlyIn.filter((x) => x !== id))
  return (
    <Field label="Gilt für" hint="Änderungen gelten ab dem nächsten Lauf eines Threads. Einzelne Projekte schaltest du auch in deren Einstellungen ab.">
      <div className="flex flex-col gap-2">
        <RadioGroup label="Gilt für" className="flex gap-5">
          {(
            [
              ['all', 'Alle Projekte und Chats'],
              ['only', 'Nur ausgewählte']
            ] as const
          ).map(([k, text]) => (
            <label key={k} className="flex cursor-pointer items-center gap-2 text-[13.5px]">
              <Radio checked={scope === k} onSelect={() => onScope(k)} label={text} />
              {text}
            </label>
          ))}
        </RadioGroup>
        {scope === 'only' && (
          <div className="flex max-h-[160px] flex-col gap-1.5 overflow-y-auto rounded-xl border border-line2 px-3 py-2">
            {targets.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-[13.5px]">
                <Checkbox checked={onlyIn.includes(t.id)} onChange={(v) => toggle(t.id, v)} label={t.name} />
                <span className={t.id === INBOX_PROJECT_ID ? 'text-text2' : ''}>{t.name}</span>
              </label>
            ))}
            {onlyIn.length === 0 && <span className="text-xs text-danger">Mindestens ein Projekt wählen</span>}
          </div>
        )}
      </div>
    </Field>
  )
}

/** Kurztext zum Bereich für die Liste. */
function scopeText(c: Connector, names: Map<string, string>): string {
  const name = (id: string) => (id === INBOX_PROJECT_ID ? 'Ohne Projekt' : (names.get(id) ?? 'gelöschtes Projekt'))
  if (c.scope === 'only') return c.onlyIn.length ? `Nur: ${c.onlyIn.map(name).join(', ')}` : 'Nur ausgewählte – keins gewählt'
  return c.offIn.length ? `Alle Projekte, aus in: ${c.offIn.map(name).join(', ')}` : 'Alle Projekte und Chats'
}

/** Herkunft eines Connectors in einer Zeile; null bei Altdaten ohne Angabe. */
function OriginLine({ c }: { c: Connector }) {
  const o = c.origin
  // Geräte-Übernahme hat bis zur Freigabe ihre eigene Zeile
  if (!o || (o.kind === 'device' && c.handoffFrom)) return null
  const text =
    o.kind === 'registry'
      ? `Aus der MCP-Registry${o.label ? ` · ${o.label}` : ''}`
      : o.kind === 'import'
        ? `Aus ${o.label ?? 'einem anderen Programm'} übernommen`
        : o.kind === 'device'
          ? `Von ${o.label ?? 'einem anderen Gerät'} übernommen`
          : o.kind === 'source'
            ? `Aus der Quelle ${o.label ?? ''}`.trim()
            : 'Selbst hinzugefügt'
  return (
    <div className="flex items-center gap-1 text-xs text-muted">
      <span className="truncate">{text}</span>
      {o.verified ? (
        <span className="inline-flex flex-none items-center gap-0.5 text-ok" title="Herausgeber (Domain oder GitHub-Konto) von der MCP-Registry geprüft">
          <BadgeCheck size={12} /> geprüft
        </span>
      ) : (
        <span className="flex-none" title="Herausgeber nicht von der MCP-Registry geprüft">
          · ungeprüft
        </span>
      )}
    </div>
  )
}

const SOURCE_LABELS: Record<ConnectorImportCandidate['source'], string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', opencode: 'OpenCode', grok: 'Grok Build' }

/** Vorhandene MCP-Server aus den CLI-Konfigurationen (nur lesend, Werte maskiert) auswählen und übernehmen. */
function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (imported: Connector[]) => void | Promise<void> }) {
  const scan = useApi('hub.connectors.importScan', [])
  const [sel, setSel] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)
  const items = scan.data ?? []
  const selected = sel ?? new Set(items.filter((c) => c.status === 'new').map((c) => c.id))
  const toggle = (id: string) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSel(next)
  }
  const apply = async () => {
    setBusy(true)
    const res = await act('hub.connectors.importApply', [...selected])
    setBusy(false)
    if (!res) return
    if (res.imported.length) toast.success(`${res.imported.length} ${res.imported.length === 1 ? 'Connector' : 'Connectors'} übernommen`)
    for (const s of res.skipped.slice(0, 3)) toast.error(s.reason)
    await onDone(res.imported)
  }
  const statusChip = (c: ConnectorImportCandidate) =>
    c.status === 'new' ? null : (
      <span className={cx('rounded-md px-1.5 text-[11px]', c.status === 'duplicate' ? 'bg-[#F3F1EC] text-[#4A4945]' : 'bg-[#FBE3E1] text-[#A33A31]')}>
        {c.status === 'duplicate' ? (c.duplicateInScan ? `gleich wie: ${c.duplicateOf}` : `schon da: ${c.duplicateOf}`) : 'nicht übernehmbar'}
      </span>
    )
  return (
    <Modal
      title="MCP-Server aus CLIs übernehmen"
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {selected.size} übernehmen
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        <p className="m-0 mb-1 text-xs text-muted">
          Gelesen aus Claude Code, Codex, Gemini CLI, OpenCode und Grok Build – die Dateien werden nicht verändert. Werte von Kopfzeilen und Umgebungsvariablen landen nur im
          verschlüsselten Speicher.
        </p>
        {scan.loading && !scan.data && <Spinner />}
        {scan.data && items.length === 0 && <span className="text-[13px] text-muted">Keine MCP-Server in den CLI-Konfigurationen gefunden.</span>}
        {items.map((c) => (
          <label key={c.id} className={cx('flex items-start gap-2.5 border-b border-[#F0EEEA] py-2.5', c.status !== 'new' && !c.duplicateInScan && 'opacity-70')}>
            <Checkbox className="mt-1" disabled={c.status !== 'new' && !c.duplicateInScan} checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-medium">{c.name || c.originalName}</span>
                {c.name && c.name !== c.originalName && <span className="text-xs text-muted">({c.originalName})</span>}
                <span className="rounded-md bg-[#F3F1EC] px-1.5 text-[11px] text-[#4A4945]">{c.transport === 'http' ? 'HTTP' : c.transport}</span>
                {statusChip(c)}
              </div>
              <span className="text-xs text-muted">
                {SOURCE_LABELS[c.source]} · {c.origin}
              </span>
              {(c.url || c.command) && <span className="truncate font-mono text-xs text-[#4A4945]">{c.url ?? `${c.command} ${joinArgs(c.args)}`}</span>}
              {(c.headers.length > 0 || c.env.length > 0) && (
                <span className="text-xs text-muted">{[...c.headers, ...c.env].map((e) => `${e.key}: ${e.masked}`).join(' · ')}</span>
              )}
              {c.warnings.map((w) => (
                <span key={w} className="text-xs text-[#7A5B12]">
                  ! {w}
                </span>
              ))}
            </div>
          </label>
        ))}
      </div>
    </Modal>
  )
}

export function ConnectorsView() {
  const list = useApi('hub.connectors.list', [])
  const [edit, setEdit] = useState<Connector | null | 'new'>(null)
  const [importing, setImporting] = useState(false)
  const [catalog, setCatalog] = useState(false)
  const [checking, setChecking] = useState<string | null>(null)
  const items = list.data ?? []
  const s = useStore()
  const projectNames = new Map(s.projects.map((p) => [p.id, p.name]))

  // Vom anderen Gerät übernommen: Befehl bzw. Adresse lief hier noch nie – erst zeigen und bestätigen lassen
  const releaseHandoff = async (c: Connector): Promise<boolean> => {
    if (!c.handoffFrom) return true
    const target = c.transport === 'stdio' ? `${c.command} ${joinArgs(c.args)}` : (c.url ?? '')
    const text = (
      <div className="flex flex-col gap-2">
        <span>
          „{c.name}“ wurde von {c.handoffFrom} übernommen und lief hier noch nie. {c.transport === 'stdio' ? 'Dieser Befehl wird gestartet:' : 'Diese Adresse wird aufgerufen:'}
        </span>
        <code className="break-all rounded-md bg-raised2 px-2 py-1.5 font-mono text-xs">{target}</code>
        <span>
          Zugangsdaten sind nicht mitgekommen
          {c.handoffMasked?.length ? ` (auch geleert: ${c.handoffMasked.join(', ')})` : ''} – fehlende Werte über „Bearbeiten“ eintragen.
        </span>
      </div>
    )
    const ok = await confirmDialog(text, {
      title: 'Übernommenen Connector freigeben',
      confirmLabel: 'Freigeben'
    })
    return ok && !!(await act('hub.connectors.confirmHandoff', c.id))
  }
  const toggle = async (c: Connector, on: boolean) => {
    if (on && !(await releaseHandoff(c))) return
    await act('hub.connectors.setEnabled', c.id, on)
    list.reload()
  }
  const check = async (c: Connector) => {
    if (!(await releaseHandoff(c))) return list.reload()
    setChecking(c.id)
    const r = await act('hub.connectors.check', c.id)
    setChecking(null)
    list.reload()
    if (r?.status === 'ok') toast.success(`„${c.name}“ verbunden · ${r.statusDetail}`)
    else if (r) toast.error(`„${c.name}“: ${r.statusDetail ?? 'nicht erreichbar'}`)
  }
  const signIn = async (c: Connector) => {
    if (!(await releaseHandoff(c))) return list.reload()
    setChecking(c.id)
    toast.success(`Anmeldung für „${c.name}“ im Browser geöffnet …`)
    const r = await act('hub.connectors.oauthSignIn', c.id)
    setChecking(null)
    list.reload()
    if (r?.status === 'ok') toast.success(`„${c.name}“ angemeldet · ${r.statusDetail}`)
    else if (r) toast.error(`„${c.name}“: ${r.statusDetail ?? 'nicht erreichbar'}`)
  }
  const signOut = async (c: Connector) => {
    await act('hub.connectors.oauthSignOut', c.id)
    list.reload()
  }
  const remove = async (c: Connector) => {
    if (!(await confirmDialog(`Connector „${c.name}“ entfernen? Gespeicherte Werte werden gelöscht.`, { title: 'Connector entfernen', confirmLabel: 'Entfernen', danger: true }))) return
    await act('hub.connectors.delete', c.id)
    list.reload()
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="title-28">Connectors</h1>
            <Button className="ml-auto" onClick={() => setImporting(true)}>
              <Download size={14} /> Aus CLIs übernehmen
            </Button>
            <Button onClick={() => setCatalog(true)}>
              <LayoutGrid size={14} /> Katalog
            </Button>
            <Button variant="primary" onClick={() => setEdit('new')}>
              <Plus size={14} /> Connector hinzufügen
            </Button>
          </div>
          <p className="m-0 -mt-2 text-[13px] leading-normal text-muted">Eigene MCP-Server stehen jedem Thread zur Verfügung, egal mit welcher Harness er läuft – in allen Projekten oder nur in ausgewählten, auch für Chats ohne Projekt.</p>
          {list.loading && !list.data && <Spinner />}
          {list.data && items.length === 0 && (
            <Empty title="Noch keine Connectors" icon={<Plug size={18} />}>
              Wähle einen Server aus dem Katalog oder trage ihn per URL bzw. als lokalen Befehl ein. Zugangsdaten bleiben verschlüsselt auf diesem Gerät.
            </Empty>
          )}
          <div className="flex flex-col">
            {items.map((c) => (
              <div key={c.id} className="flex items-start gap-3 border-b border-[#F0EEEA] py-3.5">
                <div className="pt-0.5">
                  <Switch checked={c.enabled} label={c.enabled ? 'Ausschalten' : 'Einschalten'} onChange={(on) => void toggle(c, on)} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={cx('h-[7px] w-[7px] flex-none rounded-full', c.status === 'ok' ? 'bg-[#2E7D57]' : c.status === 'error' ? 'bg-[#C0392B]' : 'bg-[#B5B2AA]')}
                      title={c.status === 'ok' ? 'Verbunden' : c.status === 'error' ? 'Fehler' : 'Nicht geprüft'}
                    />
                    <span className="text-[14px] font-medium">{c.name}</span>
                    <span className="rounded-md bg-[#F3F1EC] px-1.5 text-[11px] text-[#4A4945]">{c.transport === 'http' ? 'HTTP' : c.transport === 'sse' ? 'SSE' : 'stdio'}</span>
                    <span className="truncate text-xs text-muted">{scopeText(c, projectNames)}</span>
                  </div>
                  <div className="truncate font-mono text-xs text-[#4A4945]" title={c.transport !== 'stdio' ? (c.url ?? '') : `${c.command} ${joinArgs(c.args)}`}>
                    {c.transport !== 'stdio' ? c.url : `${c.command} ${joinArgs(c.args)}`}
                  </div>
                  {(c.headers.length > 0 || c.env.length > 0) && (
                    <div className="text-xs text-muted">
                      {[...c.headers, ...c.env].map((e) => `${e.key}: ${e.hasValue ? '••••••' : 'leer'}`).join(' · ')}
                    </div>
                  )}
                  <div className={cx('text-xs', c.status === 'error' ? 'text-[#A33A31]' : 'text-muted')}>
                    {c.status === 'unknown' ? 'Noch nicht geprüft' : c.statusDetail}
                    {c.checkedAt && <span className="text-muted"> · geprüft {relTime(c.checkedAt)}</span>}
                  </div>
                  <OriginLine c={c} />
                  {c.handoffFrom && (
                    <div className="text-xs text-ink2">Übernommen von {c.handoffFrom} – ohne Zugangsdaten. Vor dem Einschalten ansehen und freigeben.</div>
                  )}
                  <ConnectorTools c={c} onChanged={list.reload} />
                  {c.auth === 'oauth' && c.oauth && (
                    <div className={cx('flex items-center gap-1.5 text-xs', c.oauth.error ? 'text-[#A33A31]' : 'text-muted')}>
                      <KeyRound size={12} className="flex-none" />
                      {c.oauth.signedIn
                        ? `OAuth angemeldet${c.oauth.expiresAt ? ` · Token bis ${new Date(c.oauth.expiresAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : ''}${c.oauth.hasRefreshToken ? ' · frischt sich selbst auf' : ''}`
                        : 'OAuth: nicht angemeldet'}
                      {c.oauth.error && <span> · {c.oauth.error}</span>}
                    </div>
                  )}
                </div>
                <div className="flex flex-none items-center gap-1">
                  {c.auth === 'oauth' && (
                    <Button size="sm" onClick={() => void signIn(c)} disabled={checking === c.id}>
                      <KeyRound size={12} /> {c.oauth?.signedIn ? 'Neu anmelden' : 'Anmelden'}
                    </Button>
                  )}
                  {c.auth === 'oauth' && c.oauth?.signedIn && (
                    <IconButton label="Abmelden" onClick={() => void signOut(c)}>
                      <LogOut size={14} />
                    </IconButton>
                  )}
                  <Button size="sm" onClick={() => void check(c)} disabled={checking === c.id}>
                    {checking === c.id ? <Spinner /> : <RefreshCw size={12} />} {c.status === 'unknown' ? 'Prüfen' : 'Neu verbinden'}
                  </Button>
                  <IconButton label="Bearbeiten" onClick={() => setEdit(c)}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label="Entfernen" onClick={() => void remove(c)}>
                    <X size={15} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
          {/* Chats ohne Projekt haben keine Projekt-Einstellungen – ihre Schalter stehen hier */}
          {items.length > 0 && s.inbox && (
            <section className="flex flex-col gap-2 pt-2">
              <h2 className="m-0 text-[15px] font-medium">In Chats ohne Projekt</h2>
              <ProjectConnectors key={list.data?.map((c) => `${c.id}:${c.enabled}:${c.scope}:${c.onlyIn.join('|')}:${c.offIn.join('|')}`).join()} projectId={INBOX_PROJECT_ID} hideManage onChanged={list.reload} />
            </section>
          )}
          <SourcesSection kind="connectors" onInstalled={list.reload} />
        </div>
      </div>
      {catalog && (
        <CatalogDialog
          onClose={() => setCatalog(false)}
          onInstalled={(c, needsSignIn) => {
            setCatalog(false)
            list.reload()
            // Entfernte Server mit OAuth: Anmeldung gleich anbieten (öffnet den Browser erst auf Klick)
            if (needsSignIn) void confirmDialog(`„${c.name}“ verlangt eine Anmeldung beim Anbieter. Jetzt im Browser anmelden?`, { title: 'Anmelden', confirmLabel: 'Anmelden' }).then((ok) => {
              if (ok) void signIn(c)
            })
          }}
        />
      )}
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onDone={async (imported) => {
            setImporting(false)
            list.reload()
            // gleich prüfen, damit Status und Werkzeuge stimmen
            for (const c of imported) if (c.enabled) await act('hub.connectors.check', c.id)
            list.reload()
          }}
        />
      )}
      {edit && (
        <ConnectorDialog
          initial={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={(c, signInNow) => {
            setEdit(null)
            list.reload()
            if (signInNow) return void signIn(c)
            if (c.status === 'error') toast.error(`Gespeichert, aber nicht erreichbar: ${c.statusDetail ?? ''}`)
            else toast.success(`„${c.name}“ gespeichert`)
          }}
        />
      )}
    </main>
  )
}
