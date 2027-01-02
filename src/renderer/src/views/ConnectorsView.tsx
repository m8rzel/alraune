// Connectors: custom MCP servers (http or stdio), apply to all harnesses. Values only masked, never read back.
import { useEffect, useState } from 'react'
import { BadgeCheck, ChevronRight, Download, KeyRound, LayoutGrid, LogOut, Pencil, Plug, Plus, RefreshCw, X } from 'lucide-react'
import { MAX_CONNECTOR_HEADERS, type ConnectorClientMode, type ConnectorImportCandidate, type ConnectorInput, type ConnectorScope, type ConnectorView as Connector } from '@shared/api/hub'
import { INBOX_PROJECT_ID } from '@shared/types'
import { selectCls } from '../components/hub/ImportDialog'
import { CatalogDialog } from '../components/hub/CatalogDialog'
import { PasteBox, PasteReview } from '../components/hub/PasteConnector'
import { AccountDialog } from '../components/hub/AccountDialog'
import { AgentSetupButton, AgentSetupDialog, type AgentSetupTarget } from '../components/hub/AgentSetupDialog'
import { ConnectorTools } from '../components/hub/ConnectorTools'
import { OtherMacs, PendingDevices, useShare } from '../components/hub/OtherDevices'
import { Button, Empty, Field, IconButton, inputCls, Modal, Spinner, Switch } from '../components/ui'
import { act, invoke, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { ProjectConnectors } from '../components/project/ProjectIntegrations'
import { cx, relTime } from '../lib/format'
import { toast } from '../lib/toast'
import { Checkbox, confirmDialog, Radio, RadioGroup, Select } from '../components/controls'
import { SourcesSection } from '../components/hub/SourcesSection'
import { PRODUCT_NAME } from '@shared/brand'
import { connectorService, connectorTitle, MAX_ACCOUNT_LABEL } from '@shared/connector-accounts'
import { needsManualSetup } from '@shared/connector-setup'
import { localeTag, t, tn } from '@shared/i18n'
import type { ConnectorUpdate, PasteResult } from '@shared/connector-paste'

interface EntryDraft {
  key: string
  /** empty + hasValue = keep old value */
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
            <input aria-label={t('Name')} className={inputCls} placeholder={keyPlaceholder} value={e.key} onChange={(ev) => update(i, { key: ev.target.value })} />
          </div>
          <input
            aria-label={t('Value')}
            type="password"
            autoComplete="off"
            className={inputCls}
            placeholder={e.hasValue ? t('•••••• (unchanged)') : t('Value')}
            value={e.value}
            onChange={(ev) => update(i, { value: ev.target.value })}
          />
          <IconButton label={t('Remove')} className="h-9 w-9 flex-none" onClick={() => onChange(entries.filter((_, j) => j !== i))}>
            <X size={14} />
          </IconButton>
        </div>
      ))}
      <button
        className="self-start text-xs text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink disabled:cursor-default disabled:no-underline disabled:opacity-60"
        disabled={max !== undefined && entries.length >= max}
        title={max !== undefined && entries.length >= max ? t('At most {max}', { max }) : undefined}
        onClick={() => onChange([...entries, { key: '', value: '', hasValue: false }])}
      >
        {t('+ Entry')}
      </button>
      <span className="text-xs text-muted">{t('Values are stored encrypted with keychain protection and never shown.')}</span>
    </div>
  )
}

type Transport = Connector['transport']

/** Sign-in like in Claude: none, on demand ("Sign in" button) or right after saving. */
type SignInMode = 'none' | 'onDemand' | 'now'

function ConnectorDialog({ initial, onClose, onSaved, onPasted }: { initial: Connector | null; onClose: () => void; onSaved: (c: Connector, signInNow: boolean) => void; onPasted?: (r: PasteResult) => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [account, setAccount] = useState(initial?.account ?? '')
  const [transport, setTransport] = useState<Transport>(initial?.transport ?? 'http')
  // Remote server: transport is under "Advanced"; as long as it isn't chosen by hand, the URL decides (/sse → SSE)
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
  // empty = keep stored secret; "clearSecret" deletes it
  const [clientSecret, setClientSecret] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  // Like in Claude: name and URL up front, sign-in and headers under "Advanced settings"
  const [advanced, setAdvanced] = useState(!!initial && (initial.auth === 'oauth' || initial.headers.length > 0))
  const [scope, setScope] = useState<ConnectorScope>(initial?.scope ?? 'all')
  const [onlyIn, setOnlyIn] = useState<string[]>(initial?.onlyIn ?? [])
  const [busy, setBusy] = useState(false)
  const share = useShare()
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
      account,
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
    // The published identity's address applies to all connectors
    if (transport === 'http' && auth === 'oauth' && clientMode === 'published' && metaUrl.trim() !== metaUrlLoaded) {
      if ((await act('hub.connectors.setClientMetadataUrl', metaUrl.trim())) === undefined) return setBusy(false)
    }
    const saved = await act('hub.connectors.save', input)
    if (!saved) return setBusy(false)
    // "Ohne Projekt" only exists after the first chat – create it now when selected
    if (scope === 'only' && onlyIn.includes(INBOX_PROJECT_ID)) await invoke('inbox.ensure').catch(() => undefined)
    const scoped = await act('hub.connectors.setScope', saved.id, scope, scope === 'only' ? onlyIn : [])
    if (!scoped) return setBusy(false)
    // check right away so the status is correct
    const checked = await act('hub.connectors.check', saved.id)
    setBusy(false)
    if (!initial) share.send(saved)
    // "Sign in now", or the sign-in existed and is gone due to changed settings: reconnect right away
    const reconnect = saved.auth === 'oauth' && !saved.oauth?.signedIn && (signInMode === 'now' || !!initial?.oauth?.signedIn)
    onSaved(checked ?? saved, reconnect)
  }
  return (
    <Modal
      title={initial ? t('Edit connector “{name}”', { name: connectorTitle(initial) }) : t('Add connector')}
      onClose={onClose}
      width={580}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={busy || !name.trim() || (web ? !url.trim() : !command.trim()) || (scope === 'only' && onlyIn.length === 0) || oauthHeader || (auth === 'oauth' && own && !clientId.trim())}
            onClick={() => void submit()}
          >
            {busy ? <Spinner /> : null} {t('Save and check')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {onPasted && (
          <>
            <PasteBox onRead={onPasted} />
            <div className="mt-1 flex items-center gap-3 text-xs text-muted">
              <span className="h-px flex-1 bg-line2" /> {t('or enter it yourself')} <span className="h-px flex-1 bg-line2" />
            </div>
          </>
        )}
        <div className="flex gap-3">
          <Field label={t('Name')} hint={t('Lowercase letters, digits, - and _')}>
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. linear')} />
          </Field>
          <Field label={t('Connection')}>
            <Select
              label={t('Connection')}
              value={web ? 'web' : 'stdio'}
              onChange={(v) => setTransport(v === 'stdio' ? 'stdio' : /\/sse\/?(\?.*)?$/i.test(url.trim()) && !transportPicked ? 'sse' : 'http')}
              options={[
                { value: 'web', label: t('Remote server (URL)') },
                { value: 'stdio', label: t('Local command (stdio)') }
              ]}
            />
          </Field>
        </div>
        <Field label={t('Account name (optional)')} hint={t('If you connect several accounts, e.g. Personal and Work. Agents see this name too.')}>
          <input className={inputCls} maxLength={MAX_ACCOUNT_LABEL} value={account} onChange={(e) => setAccount(e.target.value)} placeholder={t('e.g. Personal')} />
        </Field>
        {web ? (
          <>
            <Field label="URL" hint={transport === 'sse' ? t('{product} connects by itself and passes the server on to every harness.', { product: PRODUCT_NAME }) : undefined}>
              <input className={inputCls} value={url} onChange={(e) => onUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" />
            </Field>
            <button
              type="button"
              aria-expanded={advanced}
              onClick={() => setAdvanced((v) => !v)}
              className="flex items-center gap-1 self-start rounded-md text-[13px] font-medium text-text2 hover:text-ink"
            >
              <ChevronRight size={14} className={cx('transition-transform', advanced && 'rotate-90')} /> {t('Advanced settings')}
            </button>
            {advanced && (
              <Field label="Transport" hint={transportPicked ? undefined : t('Automatic based on the address: if it ends in /sse, SSE is used.')}>
                <Select
                  label="Transport"
                  value={transport}
                  onChange={(v) => (setTransport(v), setTransportPicked(true))}
                  options={[
                    { value: 'http' as Transport, label: 'Streamable HTTP' },
                    { value: 'sse' as Transport, label: t('SSE (older server)') }
                  ]}
                />
              </Field>
            )}
            {advanced && transport === 'http' && (
              <>
                <Field
                  label={t('Sign-in')}
                  hint={
                    signInMode === 'now'
                      ? t('After saving, sign-in opens in your browser.')
                      : signInMode === 'onDemand'
                        ? t('Sign in when the server asks for it – via “Sign in” on the connector.')
                        : t('No sign-in, or access via headers (e.g. API token).')
                  }
                >
                  <Select
                    label={t('Sign-in')}
                    value={signInMode}
                    onChange={setSignInMode}
                    options={[
                      { value: 'now' as SignInMode, label: t('Sign in now (OAuth)') },
                      { value: 'onDemand' as SignInMode, label: t('Sign in when needed (OAuth)') },
                      { value: 'none' as SignInMode, label: t('No sign-in') }
                    ]}
                  />
                </Field>
                {auth === 'oauth' && (
                  <Field
                    label={t('OAuth client')}
                    hint={
                      clientMode === 'auto'
                        ? t('Order of the MCP specification: published identity (if set and accepted by the server), otherwise automatic registration.')
                        : clientMode === 'published'
                          ? t('{product} signs in with the address of a client document that you host yourself. Applies to all connectors.', { product: PRODUCT_NAME })
                          : clientMode === 'dynamic'
                            ? t('The provider creates a client on the first sign-in.')
                            : t('Client created yourself at the provider. Enter this redirect there: {url}', { url: 'http://127.0.0.1:33418/callback' })
                    }
                  >
                    <Select
                      label={t('OAuth client')}
                      value={clientMode}
                      onChange={setClientMode}
                      options={[
                        { value: 'auto' as ConnectorClientMode, label: t('Automatic') },
                        { value: 'published' as ConnectorClientMode, label: t('Published identity') },
                        { value: 'dynamic' as ConnectorClientMode, label: t('Register automatically') },
                        { value: 'own' as ConnectorClientMode, label: t('Own client') }
                      ]}
                    />
                  </Field>
                )}
                {auth === 'oauth' && clientMode === 'published' && (
                  <Field label={t('Address of the client document')} hint={t('https with a path. Empty = this step is skipped; nothing is published.')}>
                    <input className={inputCls} value={metaUrl} onChange={(e) => setMetaUrl(e.target.value)} placeholder="https://example.com/alraune/client.json" />
                  </Field>
                )}
                {auth === 'oauth' && own && (
                  <div className="flex gap-3">
                    <Field label={t('OAuth client ID')}>
                      <input className={inputCls} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={t('from the provider')} />
                    </Field>
                    <Field
                      label={t('OAuth client secret (optional)')}
                      hint={initial?.oauth?.hasClientSecret && !clearSecret ? t('Saved – leave empty to keep it.') : t('Only for confidential clients; stored encrypted.')}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          autoComplete="off"
                          className={inputCls}
                          value={clientSecret}
                          disabled={!clientId.trim()}
                          onChange={(e) => setClientSecret(e.target.value)}
                          placeholder={initial?.oauth?.hasClientSecret && !clearSecret ? '••••••••' : clientId.trim() ? '' : t('enter the client ID first')}
                        />
                        {initial?.oauth?.hasClientSecret && !clearSecret && (
                          <IconButton label={t('Delete saved secret')} onClick={() => (setClearSecret(true), setClientSecret(''))}>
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
                <EntryEditor label={t('Headers')} keyPlaceholder={auth === 'oauth' && transport === 'http' ? 'X-Api-Version' : 'Authorization'} entries={headers} onChange={setHeaders} max={MAX_CONNECTOR_HEADERS} />
                {oauthHeader && <span className="-mt-2 text-xs text-danger">{t('With OAuth, sign-in sets “Authorization” – please remove this header.')}</span>}
              </>
            )}
          </>
        ) : (
          <>
            <div className="flex gap-3">
              <Field label={t('Command')}>
                <input className={inputCls} value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
              </Field>
              <Field label={t('Arguments')} hint={t('Spaces separate, "…" groups')}>
                <input className={inputCls} value={args} onChange={(e) => setArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-everything" />
              </Field>
            </div>
            <EntryEditor label={t('Environment variables')} keyPlaceholder="API_KEY" entries={env} onChange={setEnv} />
          </>
        )}
        <ScopeEditor scope={scope} onlyIn={onlyIn} onScope={setScope} onOnlyIn={setOnlyIn} />
        {!initial && share.box}
      </div>
    </Modal>
  )
}

/** Applies to: all projects or only selected ones (incl. "Ohne Projekt" for chats). Disabling per project is done in the project settings. */
function ScopeEditor({ scope, onlyIn, onScope, onOnlyIn }: { scope: ConnectorScope; onlyIn: string[]; onScope: (s: ConnectorScope) => void; onOnlyIn: (ids: string[]) => void }) {
  const s = useStore()
  const targets = [{ id: INBOX_PROJECT_ID, name: t('No project (chats)') }, ...s.projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name }))]
  const toggle = (id: string, on: boolean) => onOnlyIn(on ? [...new Set([...onlyIn, id])] : onlyIn.filter((x) => x !== id))
  return (
    <Field label={t('Applies to')} hint={t('Changes apply from a thread’s next run. You can also turn off individual projects in their settings.')}>
      <div className="flex flex-col gap-2">
        <RadioGroup label={t('Applies to')} className="flex gap-5">
          {(
            [
              ['all', 'All projects and chats'],
              ['only', 'Selected only']
            ] as const
          ).map(([k, text]) => (
            <label key={k} className="flex cursor-pointer items-center gap-2 text-[13.5px]">
              <Radio checked={scope === k} onSelect={() => onScope(k)} label={t(text)} />
              {t(text)}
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
            {onlyIn.length === 0 && <span className="text-xs text-danger">{t('Pick at least one project')}</span>}
          </div>
        )}
      </div>
    </Field>
  )
}

/** Short text about the scope for the list. */
function scopeText(c: Connector, names: Map<string, string>): string {
  const name = (id: string) => (id === INBOX_PROJECT_ID ? t('No project') : (names.get(id) ?? t('deleted project')))
  if (c.scope === 'only') return c.onlyIn.length ? t('Only: {list}', { list: c.onlyIn.map(name).join(', ') }) : t('Selected only – none picked')
  return c.offIn.length ? t('All projects, off in: {list}', { list: c.offIn.map(name).join(', ') }) : t('All projects and chats')
}

/** Origin of a connector in one line; null for legacy data without that info. */
function OriginLine({ c }: { c: Connector }) {
  const o = c.origin
  // A device import has its own line until approved
  if (!o || (o.kind === 'device' && c.handoffFrom)) return null
  const text =
    o.kind === 'registry'
      ? o.label ? t('From the MCP registry · {label}', { label: o.label }) : t('From the MCP registry')
      : o.kind === 'import'
        ? o.label ? t('Imported from {label}', { label: o.label }) : t('Imported from another program')
        : o.kind === 'device'
          ? o.label ? t('Taken over from {label}', { label: o.label }) : t('Taken over from another device')
          : o.kind === 'source'
            ? t('From the source {label}', { label: o.label ?? '' }).trim()
            : t('Added by you')
  return (
    <div className="flex items-center gap-1 text-xs text-muted">
      <span className="truncate">{text}</span>
      {o.verified ? (
        <span className="inline-flex flex-none items-center gap-0.5 text-ok" title={t('Publisher (domain or GitHub account) verified by the MCP registry')}>
          <BadgeCheck size={12} /> {t('verified')}
        </span>
      ) : (
        <span className="flex-none" title={t('Publisher not verified by the MCP registry')}>
          · {t('unverified')}
        </span>
      )}
    </div>
  )
}

const SOURCE_LABELS: Record<ConnectorImportCandidate['source'], string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', opencode: 'OpenCode', grok: 'Grok Build' }

/** Pick and import existing MCP servers from the CLI configurations (read-only, values masked). */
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
    if (res.imported.length) toast.success(tn(res.imported.length, '{count} connector imported', '{count} connectors imported'))
    for (const s of res.skipped.slice(0, 3)) toast.error(s.reason)
    await onDone(res.imported)
  }
  const statusChip = (c: ConnectorImportCandidate) =>
    c.status === 'new' ? null : (
      <span className={cx('rounded-md px-1.5 text-[11px]', c.status === 'duplicate' ? 'bg-[#F3F1EC] text-[#4A4945]' : 'bg-[#FBE3E1] text-[#A33A31]')}>
        {c.status === 'duplicate' ? (c.duplicateInScan ? t('same as: {name}', { name: c.duplicateOf }) : t('already there: {name}', { name: c.duplicateOf })) : t('can’t be imported')}
      </span>
    )
  return (
    <Modal
      title={t('Import MCP servers from CLIs')}
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {t('Import {count}', { count: selected.size })}
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        <p className="m-0 mb-1 text-xs text-muted">
          {t('Read from Claude Code, Codex, Gemini CLI, OpenCode and Grok Build – the files are not changed. Header and environment variable values only go into encrypted storage.')}
        </p>
        {scan.loading && !scan.data && <Spinner />}
        {scan.data && items.length === 0 && <span className="text-[13px] text-muted">{t('No MCP servers found in the CLI configurations.')}</span>}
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
  const list = useApi('hub.connectors.list', [], (e) => e.type === 'connectors.updated')
  const [edit, setEdit] = useState<Connector | null | 'new'>(null)
  const [adding, setAdding] = useState<Connector | null>(null)
  const [importing, setImporting] = useState(false)
  const [agent, setAgent] = useState<{ title: string; target: AgentSetupTarget } | null>(null)
  const [catalog, setCatalog] = useState(false)
  const [pasted, setPasted] = useState<PasteResult | null>(null)
  const updates = useApi('hub.connectors.updates', [])
  const [checking, setChecking] = useState<string | null>(null)
  const items = list.data ?? []
  const s = useStore()
  const projectNames = new Map(s.projects.map((p) => [p.id, p.name]))

  // Imported from another device: the command or URL has never run here – show it first and ask for confirmation
  const releaseHandoff = async (c: Connector): Promise<boolean> => {
    if (!c.handoffFrom) return true
    const target = c.transport === 'stdio' ? `${c.command} ${joinArgs(c.args)}` : (c.url ?? '')
    const text = (
      <div className="flex flex-col gap-2">
        <span>
          {t('“{name}” was taken over from {from} and has never run here.', { name: connectorTitle(c), from: c.handoffFrom })} {c.transport === 'stdio' ? t('This command will be started:') : t('This address will be called:')}
        </span>
        <code className="break-all rounded-md bg-raised2 px-2 py-1.5 font-mono text-xs">{target}</code>
        <span>
          {c.handoffComplete
            ? t('The credentials came along.')
            : c.handoffMasked?.length
            ? t('Credentials did not come along (also cleared: {list}) – enter missing values via “Edit”.', { list: c.handoffMasked.join(', ') })
            : t('Credentials did not come along – enter missing values via “Edit”.')}
        </span>
      </div>
    )
    const ok = await confirmDialog(text, {
      title: t('Approve taken-over connector'),
      confirmLabel: t('Approve')
    })
    return ok && !!(await act('hub.connectors.confirmHandoff', c.id))
  }
  const setUpWithAgent = async (c: Connector) => {
    // Approving clears the names of the missing values: pass them on
    const fields = [...c.headers, ...c.env].filter((e) => !e.hasValue).map((e) => e.key)
    if (!(await releaseHandoff(c))) return
    list.reload()
    setAgent({ title: connectorTitle(c), target: { connectorId: c.id, fields } })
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
    if (r?.status === 'ok') toast.success(t('“{name}” connected · {detail}', { name: connectorTitle(c), detail: r.statusDetail }))
    else if (r) toast.error(t('“{name}”: {detail}', { name: connectorTitle(c), detail: r.statusDetail ?? t('not reachable') }))
  }
  // Pinned packages only change here, with the new command in view
  const update = async (c: Connector, u: ConnectorUpdate) => {
    const text = (
      <div className="flex flex-col gap-2">
        <span>{t('Version {current} becomes {latest}. This command will be started:', { current: u.current, latest: u.latest })}</span>
        <code className="break-all rounded-md bg-raised2 px-2 py-1.5 font-mono text-xs">{u.command}</code>
      </div>
    )
    if (!(await confirmDialog(text, { title: t('Update “{name}”', { name: connectorTitle(c) }), confirmLabel: t('Update') }))) return
    const next = await act('hub.connectors.applyUpdate', u.id, u.command)
    updates.reload()
    if (next) await check(next)
  }
  const signIn = async (c: Connector) => {
    if (!(await releaseHandoff(c))) return list.reload()
    setChecking(c.id)
    toast.success(t('Sign-in for “{name}” opened in the browser …', { name: connectorTitle(c) }))
    const r = await act('hub.connectors.oauthSignIn', c.id)
    setChecking(null)
    list.reload()
    if (r?.status === 'ok') toast.success(t('“{name}” signed in · {detail}', { name: connectorTitle(c), detail: r.statusDetail }))
    else if (r) toast.error(t('“{name}”: {detail}', { name: connectorTitle(c), detail: r.statusDetail ?? t('not reachable') }))
  }
  const signOut = async (c: Connector) => {
    await act('hub.connectors.oauthSignOut', c.id)
    list.reload()
  }
  const remove = async (c: Connector) => {
    if (!(await confirmDialog(t('Remove connector “{name}”? Saved values will be deleted.', { name: connectorTitle(c) }), { title: t('Remove connector'), confirmLabel: t('Remove'), danger: true }))) return
    await act('hub.connectors.delete', c.id)
    list.reload()
  }

  return (
    <div className="flex flex-col gap-[22px] pt-2">
          <div className="flex items-center gap-3">
            <Button className="ml-auto" onClick={() => setImporting(true)}>
              <Download size={14} /> {t('Import from CLIs')}
            </Button>
            <Button onClick={() => setCatalog(true)}>
              <LayoutGrid size={14} /> {t('Catalog')}
            </Button>
            <Button variant="primary" onClick={() => setEdit('new')}>
              <Plus size={14} /> {t('Add connector')}
            </Button>
          </div>
          <p className="m-0 -mt-2 text-[13px] leading-normal text-muted">{t('Your own MCP servers are available to every thread, whichever harness it runs on – in all projects or only selected ones, also for chats without a project.')}</p>
          <OtherMacs />
          {list.loading && !list.data && <Spinner />}
          {list.data && items.length === 0 && (
            <Empty title={t('No connectors yet')} icon={<Plug size={18} />}>
              {t('Pick a server from the catalog or paste a link or configuration under “Add connector”. Credentials stay encrypted on this device.')}
            </Empty>
          )}
          <div className="flex flex-col">
            {items.map((c, i) => (
              <div key={c.id} className="flex items-start gap-3 border-b border-[#F0EEEA] py-3.5">
                <div className="pt-0.5">
                  <Switch checked={c.enabled} label={c.enabled ? t('Turn off') : t('Turn on')} onChange={(on) => void toggle(c, on)} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={cx('h-[7px] w-[7px] flex-none rounded-full', c.status === 'ok' ? 'bg-[#2E7D57]' : c.status === 'error' ? 'bg-[#C0392B]' : 'bg-[#B5B2AA]')}
                      title={c.status === 'ok' ? t('Connected') : c.status === 'error' ? t('Error') : t('Not checked')}
                    />
                    <span className="flex-none text-[14px] font-medium">{connectorTitle(c)}</span>
                    {connectorTitle(c) !== c.name && c.name !== connectorService(c) && <span className="truncate font-mono text-[11px] text-muted">{c.name}</span>}
                    <span className="rounded-md bg-[#F3F1EC] px-1.5 text-[11px] text-[#4A4945]">{c.transport === 'http' ? 'HTTP' : c.transport === 'sse' ? 'SSE' : 'stdio'}</span>
                    <span className="truncate text-xs text-muted">{scopeText(c, projectNames)}</span>
                  </div>
                  <div className="truncate font-mono text-xs text-[#4A4945]" title={c.transport !== 'stdio' ? (c.url ?? '') : `${c.command} ${joinArgs(c.args)}`}>
                    {c.transport !== 'stdio' ? c.url : `${c.command} ${joinArgs(c.args)}`}
                  </div>
                  {(c.headers.length > 0 || c.env.length > 0) && (
                    <div className="text-xs text-muted">
                      {[...c.headers, ...c.env].map((e) => `${e.key}: ${e.hasValue ? '••••••' : t('empty')}`).join(' · ')}
                    </div>
                  )}
                  <div className={cx('text-xs', c.status === 'error' ? 'text-[#A33A31]' : 'text-muted')}>
                    {c.status === 'unknown' ? t('Not checked yet') : c.statusDetail}
                    {c.checkedAt && <span className="text-muted"> · {t('checked {time}', { time: relTime(c.checkedAt) })}</span>}
                  </div>
                  <OriginLine c={c} />
                  {(updates.data ?? [])
                    .filter((u) => u.id === c.id)
                    .map((u) => (
                      <button key={u.id} type="button" className="w-fit text-xs text-ink2 underline decoration-line3 underline-offset-2 hover:text-ink" onClick={() => void update(c, u)}>
                        {t('Version {latest} is available (pinned: {current})', { latest: u.latest, current: u.current })}
                      </button>
                    ))}
                  {c.handoffFrom && (
                    <div className="text-xs text-ink2">{c.handoffComplete ? t('Taken over from {from}. Review and approve before turning it on.', { from: c.handoffFrom }) : t('Taken over from {from} – without credentials. Review and approve before turning it on.', { from: c.handoffFrom })}</div>
                  )}
                  <PendingDevices c={c} onChanged={list.reload} />
                  <ConnectorTools c={c} onChanged={list.reload} />
                  {c.auth === 'oauth' && c.oauth && (
                    <div className={cx('flex items-center gap-1.5 text-xs', c.oauth.error ? 'text-[#A33A31]' : 'text-muted')}>
                      <KeyRound size={12} className="flex-none" />
                      {c.oauth.signedIn
                        ? [
                            t('OAuth signed in'),
                            c.oauth.expiresAt ? t('token until {time}', { time: new Date(c.oauth.expiresAt).toLocaleString(localeTag(), { dateStyle: 'short', timeStyle: 'short' }) }) : '',
                            c.oauth.hasRefreshToken ? t('refreshes itself') : ''
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : t('OAuth: not signed in')}
                      {c.oauth.error && <span> · {c.oauth.error}</span>}
                    </div>
                  )}
                  {/* Once per service, below its last account */}
                  {!c.handoffFrom && (!items[i + 1] || connectorService(items[i + 1]) !== connectorService(c)) && (
                    <button type="button" className="mt-0.5 flex w-fit items-center gap-1 text-xs text-muted hover:text-ink" onClick={() => setAdding(c)}>
                      <Plus size={12} /> {t('Connect another account')}
                    </button>
                  )}
                </div>
                <div className="flex flex-none items-center gap-1">
                  {needsManualSetup(c) && <AgentSetupButton onClick={() => void setUpWithAgent(c)} />}
                  {c.auth === 'oauth' && (
                    <Button size="sm" onClick={() => void signIn(c)} disabled={checking === c.id}>
                      <KeyRound size={12} /> {c.oauth?.signedIn ? t('Sign in again') : t('Sign in')}
                    </Button>
                  )}
                  {c.auth === 'oauth' && c.oauth?.signedIn && (
                    <IconButton label={t('Sign out')} onClick={() => void signOut(c)}>
                      <LogOut size={14} />
                    </IconButton>
                  )}
                  <Button size="sm" onClick={() => void check(c)} disabled={checking === c.id}>
                    {checking === c.id ? <Spinner /> : <RefreshCw size={12} />} {c.status === 'unknown' ? t('Check') : t('Reconnect')}
                  </Button>
                  <IconButton label={t('Edit')} onClick={() => setEdit(c)}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label={t('Remove')} onClick={() => void remove(c)}>
                    <X size={15} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
          {/* Chats without a project have no project settings – their switches are here */}
          {items.length > 0 && s.inbox && (
            <section className="flex flex-col gap-2 pt-2">
              <h2 className="m-0 text-[15px] font-medium">{t('In chats without a project')}</h2>
              <ProjectConnectors key={list.data?.map((c) => `${c.id}:${connectorTitle(c)}:${c.enabled}:${c.scope}:${c.onlyIn.join('|')}:${c.offIn.join('|')}`).join()} projectId={INBOX_PROJECT_ID} hideManage onChanged={list.reload} />
            </section>
          )}
          <SourcesSection kind="connectors" onInstalled={list.reload} />
      {catalog && (
        <CatalogDialog
          onClose={() => setCatalog(false)}
          onInstalled={(c, needsSignIn) => {
            setCatalog(false)
            list.reload()
            // Remote servers with OAuth: offer sign-in right away (opens the browser only on click)
            if (needsSignIn) void confirmDialog(t('“{name}” requires signing in with the provider. Sign in in the browser now?', { name: connectorTitle(c) }), { title: t('Sign in'), confirmLabel: t('Sign in') }).then((ok) => {
              if (ok) void signIn(c)
            })
          }}
        />
      )}
      {agent && <AgentSetupDialog {...agent} onClose={() => setAgent(null)} />}
      {adding && (
        <AccountDialog
          from={adding}
          onClose={() => setAdding(null)}
          onAdded={(c, share) => {
            setAdding(null)
            list.reload()
            // OAuth: sign in the new account right away, otherwise check its values (only what works goes to the other devices)
            if (c.auth !== 'oauth') return void check(c).finally(share)
            share()
            void signIn(c)
          }}
        />
      )}
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onDone={async (imported) => {
            setImporting(false)
            list.reload()
            // check right away so status and tools are correct
            for (const c of imported) if (c.enabled) await act('hub.connectors.check', c.id)
            list.reload()
          }}
        />
      )}
      {pasted && (
        <PasteReview
          result={pasted}
          onBack={() => {
            setPasted(null)
            setEdit('new')
          }}
          onClose={() => setPasted(null)}
          onChanged={list.reload}
          onSignIn={(c) => {
            setPasted(null)
            void signIn(c)
          }}
        />
      )}
      {edit && (
        <ConnectorDialog
          initial={edit === 'new' ? null : edit}
          onPasted={
            edit === 'new'
              ? (r) => {
                  setEdit(null)
                  setPasted(r)
                }
              : undefined
          }
          onClose={() => setEdit(null)}
          onSaved={(c, signInNow) => {
            setEdit(null)
            list.reload()
            if (signInNow) return void signIn(c)
            if (c.status === 'error') toast.error(t('Saved, but not reachable: {detail}', { detail: c.statusDetail ?? '' }))
            else toast.success(t('“{name}” saved', { name: connectorTitle(c) }))
          }}
        />
      )}
    </div>
  )
}
