// Katalog: MCP-Server aus der offiziellen MCP-Registry suchen und mit einem Klick als Connector anlegen.
// Vor dem Klick sichtbar: Herausgeber, Quelle, Version und genau der Befehl bzw. die Adresse, die Leitstand einträgt.
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, BadgeCheck, ExternalLink, Globe, Package, Search, TriangleAlert } from 'lucide-react'
import type { CatalogEntry, CatalogOption, CatalogPage, ConnectorView } from '@shared/api/hub'
import { Button, Field, inputCls, Modal, Spinner } from '../ui'
import { Radio, RadioGroup } from '../controls'
import { act, friendlyError, invoke } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { PRODUCT_NAME } from '@shared/brand'

const shellWord = (w: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
/** Angezeigter Befehl; Docker bekommt -e NAME wie beim Installieren nur für Variablen mit Wert. */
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
  const kinds = [...new Set(e.options.map((o) => (o.kind === 'remote' ? 'Remote' : (o.registryType ?? 'Paket'))))]
  return (
    <>
      {kinds.map((k) => (
        <span key={k} className="rounded-md bg-hover px-1.5 text-[11px] text-text2">
          {k === 'oci' ? 'Docker' : k}
        </span>
      ))}
    </>
  )
}

function Publisher({ e }: { e: CatalogEntry }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted" title={e.publisherKind === 'domain' ? 'Domain von der MCP-Registry geprüft' : e.publisherKind === 'github' ? 'GitHub-Konto von der MCP-Registry geprüft' : undefined}>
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
  if (!opt) return null
  const editable = opt.inputs.filter((i) => !i.fixed)
  const optional = editable.filter((i) => !i.required)
  const shown = editable.filter((i) => i.required || showOptional)
  const missing = opt.inputs.filter((i) => i.required && !i.fixed && !((values[i.name] ?? '').trim() || i.default))
  const install = async () => {
    setBusy(true)
    const r = await act('hub.catalog.install', { registryName: entry.name, version: entry.version, optionId: opt.id, values })
    setBusy(false)
    if (r) onInstalled(r.connector, r.needsSignIn)
  }
  return (
    <div className="flex flex-col gap-4">
      <button type="button" className="flex w-fit items-center gap-1 text-xs text-muted hover:text-ink" onClick={onBack}>
        <ArrowLeft size={13} /> Zurück zur Suche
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
                Quellcode <ExternalLink size={11} />
              </a>
            )}
            {entry.website && (
              <a href={entry.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
                Website <ExternalLink size={11} />
              </a>
            )}
          </div>
        </div>
      </div>

      {entry.options.length > 1 && (
        <Field label="Art der Einrichtung">
          <RadioGroup label="Art der Einrichtung" className="flex flex-col gap-1.5">
            {entry.options.map((o) => (
              <label key={o.id} className={cx('flex items-start gap-2 text-[13px]', o.unsupported && 'opacity-60')}>
                <Radio className="mt-0.5" label={o.label} checked={o.id === opt.id} onSelect={() => !o.unsupported && setOptId(o.id)} />
                <span className="flex min-w-0 flex-col">
                  <span>
                    {o.label}
                    {o.fromPublisher && <span className="text-muted"> · vom Herausgeber betrieben</span>}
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
          {opt.kind === 'remote' ? `${PRODUCT_NAME} verbindet sich mit` : `${PRODUCT_NAME} startet beim Prüfen und in Threads`}
        </span>
        <code className="block break-all font-mono text-[12px] text-ink">{commandLine(opt, values)}</code>
        <span className="text-[11px] leading-normal text-muted">
          {opt.kind === 'remote'
            ? `Zugangsdaten und Anmeldung bleiben in ${PRODUCT_NAME}; Threads erreichen den Server über ${PRODUCT_NAME}.`
            : `Lädt Code aus ${opt.registryType === 'npm' ? 'npm' : opt.registryType === 'pypi' ? 'PyPI' : opt.registryType === 'oci' ? 'der Container-Registry' : 'der Paketquelle'}${opt.version ? ` in Version ${opt.version}` : ''} – erst beim Prüfen oder wenn ein Thread den Connector nutzt, nicht jetzt.`}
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
            <Field key={i.name} label={`${i.name}${i.required ? '' : ' (optional)'}`} hint={[i.template ? `Wird eingesetzt als „${i.template}“.` : '', i.description].filter(Boolean).join(' ') || undefined}>
              <input
                className={cx(inputCls, 'font-mono')}
                type={i.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                placeholder={i.default ?? (i.template ? (i.template.match(/\{([^{}]+)\}/)?.[1] ?? 'Wert') : i.target === 'header' ? 'Wert der Kopfzeile' : 'Wert')}
                value={values[i.name] ?? ''}
                onChange={(ev) => setValues({ ...values, [i.name]: ev.target.value })}
              />
            </Field>
          ))}
          {optional.length > 0 && !showOptional && (
            <button type="button" className="w-fit text-xs text-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => setShowOptional(true)}>
              Weitere Angaben ({optional.length}, optional)
            </button>
          )}
          <span className="text-[11px] text-muted">Werte werden verschlüsselt auf diesem Gerät gespeichert und nie in Harness-Konfigurationen geschrieben, wo es sich vermeiden lässt.</span>
        </div>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={onBack}>
          Abbrechen
        </Button>
        <Button variant="primary" disabled={busy || !!opt.unsupported || missing.length > 0} onClick={() => void install()}>
          {busy && <Spinner />} Hinzufügen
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
    const t = setTimeout(() => setDebounced(query.trim()), 300)
    return () => clearTimeout(t)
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
    <Modal title={picked ? 'Connector hinzufügen' : 'Katalog'} onClose={onClose} width={680}>
      {picked ? (
        <Install
          entry={picked}
          onBack={() => setPicked(null)}
          onInstalled={(c, needsSignIn) => {
            toast.success(`„${c.name}“ hinzugefügt`)
            onInstalled(c, needsSignIn)
          }}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
            <input autoFocus className={cx(inputCls, 'pl-8')} placeholder="MCP-Server suchen, z. B. GitHub, Notion, Postgres …" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <p className="m-0 text-xs text-muted">
            Aus der offiziellen MCP-Registry. Ein Häkchen heißt: Domain bzw. GitHub-Konto des Herausgebers ist geprüft – über die Qualität des Servers sagt das nichts.
            {!debounced && ' Ohne Suche: Server der Dienste selbst.'}
          </p>
          <div className="flex max-h-[56vh] min-h-[200px] flex-col overflow-y-auto">
            {loading && !page && <Spinner />}
            {error && <span className="text-[13px] text-danger">{error}</span>}
            {!loading && !error && entries.length === 0 && <span className="text-[13px] text-muted">Nichts gefunden.</span>}
            {entries.map((e) => {
              const ok = e.options.some((o) => !o.unsupported)
              return (
                <button key={e.id} type="button" className="flex items-start gap-3 rounded-[10px] px-2 py-2.5 text-left hover:bg-hover" onClick={() => setPicked(e)}>
                  <Avatar title={e.title} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium">{e.title}</span>
                      <Kinds e={e} />
                      {!ok && <span className="text-[11px] text-warn">nur von Hand</span>}
                    </span>
                    <Publisher e={e} />
                    {e.description && <span className="line-clamp-2 text-xs text-text2">{e.description}</span>}
                  </span>
                </button>
              )
            })}
            {page?.nextCursor && (
              <Button className="mt-2 self-center" size="sm" disabled={more} onClick={() => void loadMore()}>
                {more && <Spinner />} Mehr laden
              </Button>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
