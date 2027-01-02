// Catalog: search MCP servers from the official MCP Registry and add them as a connector with one click.
// Visible before the click: publisher, source, version and exactly the command or address that Leitstand enters.
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, BadgeCheck, ExternalLink, Globe, Package, Search, TriangleAlert } from 'lucide-react'
import type { CatalogEntry, CatalogOption, CatalogPage, ConnectorView } from '@shared/api/hub'
import { Button, Field, inputCls, Modal, Spinner } from '../ui'
import { Radio, RadioGroup } from '../controls'
import { AgentSetupButton, AgentSetupDialog } from './AgentSetupDialog'
import { useShare } from './OtherDevices'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { PRODUCT_NAME } from '@shared/brand'
import { cleanAccountLabel, connectorTitle, MAX_ACCOUNT_LABEL } from '@shared/connector-accounts'
import { t } from '@shared/i18n'

const shellWord = (w: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
/** Displayed command; Docker gets -e NAME, as during installation, only for variables with a value. */
const commandLine = (o: CatalogOption, values: Record<string, string>) => {
  if (o.kind === 'remote') return o.url ?? ''
  const withValue = o.inputs.filter((i) => i.fixed || (values[i.name] ?? '').trim() || i.default).map((i) => ['-e', i.name])
  const args = o.registryType === 'oci' ? [...o.args.slice(0, 3), ...withValue.flat(), ...o.args.slice(3)] : o.args
  return [o.command ?? '', ...args].map(shellWord).join(' ')
}

function Avatar({ title }: { title: string }) {
  return <div className="flex h-9 w-9 flex-none items-center justify-center rounded-[9px] bg-hover text-[15px] font-medium text-text2">{title.slice(0, 1).toUpperCase()}</div>
}

function Kinds({ e }: { e: CatalogEntry }) {
  const kinds = [...new Set(e.options.map((o) => (o.kind === 'remote' ? 'Remote' : (o.registryType ?? 'package'))))]
  return (
    <>
      {kinds.map((k) => (
        <span key={k} className="rounded-md bg-hover px-1.5 text-[11px] text-text2">
          {k === 'oci' ? 'Docker' : k === 'package' ? t('Package') : k}
        </span>
      ))}
    </>
  )
}

function Publisher({ e }: { e: CatalogEntry }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted" title={e.publisherKind === 'domain' ? t('Domain verified by the MCP Registry') : e.publisherKind === 'github' ? t('GitHub account verified by the MCP Registry') : undefined}>
      {e.publisherKind !== 'other' && <BadgeCheck size={12} className="text-ok" />}
      {e.publisher}
    </span>
  )
}

function Install({ entry, onBack, onInstalled }: { entry: CatalogEntry; onBack: () => void; onInstalled: (c: ConnectorView, needsSignIn: boolean) => void }) {
  const usable = entry.options.filter((o) => !o.unsupported)
  const [optId, setOptId] = useState((usable[0] ?? entry.options[0])?.id ?? '')
  const opt = entry.options.find((o) => o.id === optId) ?? entry.options[0]
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [showOptional, setShowOptional] = useState(false)
  const [account, setAccount] = useState('')
  const [agent, setAgent] = useState(false)
  const share = useShare()
  // Already connected: this one becomes another account and needs a name to tell them apart
  const connected = (useApi('hub.connectors.list', []).data ?? []).filter((c) => c.origin?.kind === 'registry' && c.origin.label === entry.name)
  if (!opt) return null
  const editable = opt.inputs.filter((i) => !i.fixed)
  const optional = editable.filter((i) => !i.required)
  const shown = editable.filter((i) => i.required || showOptional)
  const missing = opt.inputs.filter((i) => i.required && !i.fixed && !((values[i.name] ?? '').trim() || i.default))
  const needsName = connected.length > 0 && !cleanAccountLabel(account)
  const install = async () => {
    setBusy(true)
    const r = await act('hub.catalog.install', { registryName: entry.name, version: entry.version, optionId: opt.id, values, account })
    setBusy(false)
    if (!r) return
    // Only what works goes on; with a sign-in it waits for that anyway
    if (share.on) void (r.needsSignIn ? Promise.resolve() : act('hub.connectors.check', r.connector.id)).then(() => share.send(r.connector))
    onInstalled(r.connector, r.needsSignIn)
  }
  return (
    <div className="flex flex-col gap-4">
      <button type="button" className="flex w-fit items-center gap-1 text-xs text-muted hover:text-ink" onClick={onBack}>
        <ArrowLeft size={13} /> {t('Back to search')}
      </button>
      <div className="flex items-start gap-3">
        <Avatar title={entry.title} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-medium">{entry.title}</span>
            {entry.version && <span className="text-xs text-muted">v{entry.version}</span>}
          </div>
          <Publisher e={entry} />
          {entry.description && <p className="m-0 mt-1 text-[13px] leading-normal text-text2">{entry.description}</p>}
          <div className="mt-1 flex flex-wrap gap-3 text-xs">
            <span className="font-mono text-muted">{entry.name}</span>
            {entry.repository && (
              <a href={entry.repository} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
                {t('Source code')} <ExternalLink size={11} />
              </a>
            )}
            {entry.website && (
              <a href={entry.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
                {t('Website')} <ExternalLink size={11} />
              </a>
            )}
          </div>
        </div>
      </div>

      {entry.options.length > 1 && (
        <Field label={t('Setup type')}>
          <RadioGroup label={t('Setup type')} className="flex flex-col gap-1.5">
            {entry.options.map((o) => (
              <label key={o.id} className={cx('flex items-start gap-2 text-[13px]', o.unsupported && 'opacity-60')}>
                <Radio className="mt-0.5" label={o.label} checked={o.id === opt.id} onSelect={() => !o.unsupported && setOptId(o.id)} />
                <span className="flex min-w-0 flex-col">
                  <span>
                    {o.label}
                    {o.fromPublisher && <span className="text-muted"> · {t('run by the publisher')}</span>}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted">{o.kind === 'remote' ? o.url : o.identifier}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </Field>
      )}

      <div className="flex flex-col gap-1.5 rounded-[10px] border border-line2 bg-raised p-3">
        <span className="flex items-center gap-1.5 text-xs font-medium text-text2">
          {opt.kind === 'remote' ? <Globe size={13} /> : <Package size={13} />}
          {opt.kind === 'remote' ? t('{product} connects to', { product: PRODUCT_NAME }) : t('{product} starts this when checking and in threads', { product: PRODUCT_NAME })}
        </span>
        <code className="block break-all font-mono text-[12px] text-ink">{commandLine(opt, values)}</code>
        <span className="text-[11px] leading-normal text-muted">
          {opt.kind === 'remote'
            ? t('Credentials and sign-in stay in {product}; threads reach the server through {product}.', { product: PRODUCT_NAME })
            : (() => {
                const from = opt.registryType === 'npm' ? 'npm' : opt.registryType === 'pypi' ? 'PyPI' : opt.registryType === 'oci' ? t('the container registry') : t('the package source')
                return opt.version
                  ? t('Loads code from {source} at version {version}, only when checking or when a thread uses the connector, not now.', { source: from, version: opt.version })
                  : t('Loads code from {source}, only when checking or when a thread uses the connector, not now.', { source: from })
              })()}
        </span>
      </div>

      {opt.unsupported && (
        <div className="flex items-start gap-2 text-[13px] text-warn">
          <TriangleAlert size={14} className="mt-0.5 flex-none" /> {opt.unsupported}
        </div>
      )}

      {editable.length > 0 && (
        <div className="flex flex-col gap-3">
          {shown.map((i) => (
            <Field key={i.name} label={i.required ? i.name : t('{name} (optional)', { name: i.name })} hint={[i.template ? t('Inserted as “{template}”.', { template: i.template }) : '', i.description].filter(Boolean).join(' ') || undefined}>
              <input
                className={cx(inputCls, 'font-mono')}
                type={i.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                placeholder={i.default ?? (i.template ? (i.template.match(/\{([^{}]+)\}/)?.[1] ?? t('Value')) : i.target === 'header' ? t('Header value') : t('Value'))}
                value={values[i.name] ?? ''}
                onChange={(ev) => setValues({ ...values, [i.name]: ev.target.value })}
              />
            </Field>
          ))}
          {optional.length > 0 && !showOptional && (
            <button type="button" className="w-fit text-xs text-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => setShowOptional(true)}>
              {t('More fields ({count}, optional)', { count: optional.length })}
            </button>
          )}
          <span className="text-[11px] text-muted">{t('Values are stored encrypted on this device and never written to harness configurations where it can be avoided.')}</span>
        </div>
      )}

      <Field
        label={connected.length ? t('Name of the new account') : t('Account name (optional)')}
        hint={connected.length ? t('Already connected: {list}. This adds another account.', { list: connected.map(connectorTitle).join(', ') }) : t('If you connect several accounts, e.g. Personal and Work. Agents see this name too.')}
      >
        <input className={inputCls} maxLength={MAX_ACCOUNT_LABEL} value={account} onChange={(e) => setAccount(e.target.value)} placeholder={connected.length ? t('e.g. Work') : t('e.g. Personal')} />
      </Field>

      {(editable.length > 0 || opt.unsupported) && (
        <div className="flex items-center gap-3 rounded-[10px] border border-line2 px-3 py-2.5">
          <span className="min-w-0 flex-1 text-[13px] leading-normal text-text2">{opt.unsupported ? t('An agent can work out the missing details and set this up for you.') : t('Don’t have these values yet? An agent can get them for you in the browser.')}</span>
          <AgentSetupButton disabled={needsName} title={needsName ? t('Enter a name for the new account first') : undefined} onClick={() => setAgent(true)} />
        </div>
      )}
      {agent && <AgentSetupDialog title={entry.title} target={{ catalog: { registryName: entry.name, version: entry.version, optionId: opt.id, account }, share: share.on }} onClose={() => setAgent(false)} />}

      {!opt.unsupported && share.box}

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={onBack}>
          {t('Cancel')}
        </Button>
        <Button variant="primary" disabled={busy || !!opt.unsupported || missing.length > 0 || needsName} onClick={() => void install()}>
          {busy && <Spinner />} {t('Add')}
        </Button>
      </div>
    </div>
  )
}

export function CatalogDialog({ onClose, onInstalled }: { onClose: () => void; onInstalled: (c: ConnectorView, needsSignIn: boolean) => void }) {
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [page, setPage] = useState<CatalogPage | null>(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [picked, setPicked] = useState<CatalogEntry | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    invoke('hub.catalog.search', debounced)
      .then((p) => live && setPage(p))
      .catch((e: unknown) => live && setError(friendlyError(e)))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [debounced])
  const loadMore = async () => {
    if (!page?.nextCursor) return
    setMore(true)
    const next = await act('hub.catalog.search', debounced, page.nextCursor)
    setMore(false)
    if (next) setPage({ entries: [...page.entries, ...next.entries], nextCursor: next.nextCursor })
  }
  const entries = useMemo(() => page?.entries ?? [], [page])

  return (
    <Modal title={picked ? t('Add connector') : t('Catalog')} onClose={onClose} width={680}>
      {picked ? (
        <Install
          entry={picked}
          onBack={() => setPicked(null)}
          onInstalled={(c, needsSignIn) => {
            toast.success(t('“{name}” added', { name: connectorTitle(c) }))
            onInstalled(c, needsSignIn)
          }}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
            <input autoFocus className={cx(inputCls, 'pl-8')} placeholder={t('Search MCP servers, e.g. GitHub, Notion, Postgres …')} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <p className="m-0 text-xs text-muted">
            {t('From the official MCP Registry. A check mark means the publisher’s domain or GitHub account is verified; it says nothing about the quality of the server.')}
            {!debounced && ` ${t('Without a search: servers from the services themselves.')}`}
          </p>
          <div className="flex max-h-[56vh] min-h-[200px] flex-col overflow-y-auto">
            {loading && !page && <Spinner />}
            {error && <span className="text-[13px] text-danger">{error}</span>}
            {!loading && !error && entries.length === 0 && <span className="text-[13px] text-muted">{t('Nothing found.')}</span>}
            {entries.map((e) => {
              const ok = e.options.some((o) => !o.unsupported)
              return (
                <button key={e.id} type="button" className="flex items-start gap-3 rounded-[10px] px-2 py-2.5 text-left hover:bg-hover" onClick={() => setPicked(e)}>
                  <Avatar title={e.title} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium">{e.title}</span>
                      <Kinds e={e} />
                      {!ok && <span className="text-[11px] text-warn">{t('manual only')}</span>}
                    </span>
                    <Publisher e={e} />
                    {e.description && <span className="line-clamp-2 text-xs text-text2">{e.description}</span>}
                  </span>
                </button>
              )
            })}
            {page?.nextCursor && (
              <Button className="mt-2 self-center" size="sm" disabled={more} onClick={() => void loadMore()}>
                {more && <Spinner />} {t('Load more')}
              </Button>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
