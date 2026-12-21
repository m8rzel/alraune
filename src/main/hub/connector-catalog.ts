// Connector-Katalog aus der offiziellen MCP-Registry (registry.modelcontextprotocol.io, öffentlich, ohne Schlüssel).
// Suchen, Einträge in Installationswege übersetzen (entfernter Server oder Paket als lokaler Befehl) und installieren:
// Werte landen verschlüsselt im Connector, entfernte Server mit OAuth melden sich über Leitstand an.
// Fremder Code läuft nie beim Suchen oder Installieren, erst wenn der Nutzer prüft oder ein Thread den Connector nutzt.
import type { CatalogEntry, CatalogInputField, CatalogInstallInput, CatalogOption, CatalogPage, ConnectorView } from '@shared/api/hub'
import { listConnectors, saveConnector } from './connectors'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

// Testinstanzen (LEITSTAND_TEST) dürfen eine Fake-Registry nutzen; sonst immer die offizielle
const TEST_REGISTRY = process.env.LEITSTAND_TEST === '1' ? process.env.LEITSTAND_CATALOG_URL : undefined
let REGISTRY = TEST_REGISTRY || 'https://registry.modelcontextprotocol.io'
/** Entfernte Server nur per https auf öffentlichen Hosts – außer mit einer Fake-Registry (Tests, lokale Testserver). */
let allowLocal = !!TEST_REGISTRY
/** Nur für Tests: andere Registry (Fake-Server). */
export function setCatalogBase(url: string, opts: { allowLocal?: boolean } = {}): void {
  REGISTRY = url.replace(/\/$/, '')
  allowLocal = opts.allowLocal ?? true
  cache.clear()
}

const CACHE_MS = 10 * 60_000
const cache = new Map<string, { at: number; page: CatalogPage }>()

/** Vorschläge ohne Suchbegriff: bekannte Dienste, je Suche der beste Treffer vom Anbieter selbst. */
const FEATURED = ['github', 'notion', 'linear', 'sentry', 'stripe', 'atlassian', 'figma', 'supabase', 'cloudflare', 'slack', 'context7', 'playwright']

interface RegArg {
  type?: 'positional' | 'named'
  name?: string
  value?: string
  default?: string
  isRequired?: boolean
  valueHint?: string
}
interface RegVar {
  name: string
  /** Feste Vorgabe oder Vorlage mit Platzhalter, z. B. „Bearer {api_key}“ */
  value?: string
  description?: string
  isRequired?: boolean
  isSecret?: boolean
  default?: string
}
interface RegServer {
  name: string
  title?: string
  description?: string
  version?: string
  websiteUrl?: string
  repository?: { url?: string; source?: string; subfolder?: string }
  remotes?: { type: string; url: string; headers?: RegVar[] }[]
  packages?: {
    registryType: string
    identifier: string
    version?: string
    runtimeHint?: string
    transport?: { type?: string }
    runtimeArguments?: RegArg[]
    packageArguments?: RegArg[]
    environmentVariables?: RegVar[]
  }[]
}
interface RegItem {
  server: RegServer
  _meta?: Record<string, { status?: string; isLatest?: boolean; publishedAt?: string } | undefined>
}

/** Herausgeber aus dem Namensraum: com.notion/mcp → notion.com (Domain geprüft), io.github.user/x → GitHub-Konto. */
export function publisherOf(name: string): { label: string; kind: 'domain' | 'github' | 'other'; domain: string | null } {
  const ns = name.split('/')[0] ?? ''
  const parts = ns.split('.')
  if (parts[0] === 'io' && parts[1] === 'github' && parts[2]) return { label: `github.com/${parts.slice(2).join('.')}`, kind: 'github', domain: null }
  if (parts.length >= 2) {
    const domain = [...parts].reverse().join('.')
    return { label: domain, kind: 'domain', domain }
  }
  return { label: ns || name, kind: 'other', domain: null }
}

const argWords = (args: RegArg[] | undefined): { words: string[]; missing: string[] } => {
  const words: string[] = []
  const missing: string[] = []
  for (const a of args ?? []) {
    const v = a.value ?? a.default
    // Platzhalter ({pfad} o. Ä.) kann Leitstand nicht füllen
    if (v !== undefined && /[{}]/.test(v)) {
      missing.push(a.name ?? a.valueHint ?? v)
      continue
    }
    if (a.type === 'named') {
      if (v !== undefined) words.push(`${a.name}`, v)
      else if (a.isRequired) missing.push(a.name ?? '?')
    } else if (v !== undefined) words.push(v)
    else if (a.isRequired) missing.push(a.valueHint ?? a.name ?? 'Argument')
  }
  return { words, missing }
}

const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/

/** Eingaben; `value` mit genau einem Platzhalter wird Vorlage (Nutzer füllt den Platzhalter), ohne Platzhalter fester Wert. */
function vars(list: RegVar[] | undefined, target: 'header' | 'env'): { inputs: CatalogInputField[]; problem: string | null } {
  const inputs: CatalogInputField[] = []
  let problem: string | null = null
  for (const v of list ?? []) {
    if (!v || typeof v.name !== 'string') continue
    if (!(target === 'env' ? ENV_RE : HEADER_RE).test(v.name)) {
      problem = t('Invalid name “{name}”. Please set it up by hand.', { name: v.name })
      continue
    }
    const holes = v.value?.match(/\{[^{}]+\}/g) ?? []
    if (holes.length > 1) problem = t('“{name}” has several placeholders. Please set it up by hand.', { name: v.name })
    inputs.push({
      name: v.name,
      description: v.description ?? '',
      required: !!v.isRequired || holes.length === 1,
      secret: !!v.isSecret,
      default: v.default ?? null,
      target,
      template: holes.length === 1 ? v.value! : null,
      fixed: v.value !== undefined && holes.length === 0 ? v.value : null
    })
  }
  return { inputs, problem }
}

/** Privater oder lokaler Host (LAN, Loopback, link-local) – vom Katalog aus nicht angeboten. */
function privateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  // IPv6-Literal: Loopback, unbestimmt, ULA, link-local und IPv4-gemappt (::ffff:…) – nur bei Adressen, nie bei Namen
  if (h.includes(':')) return h === '::1' || h === '::' || /^f[cd]/.test(h) || h.startsWith('fe80') || h.startsWith('::ffff:')
  return h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h)
}

const NPM_RUNTIME_OK = new Set(['-y', '--yes'])
const OCI_RUNTIME_OK = new Set(['-i', '--rm', '--init'])

/** Installationswege eines Eintrags; was Leitstand nicht ohne Handarbeit einrichten kann, steht in `unsupported`. */
export function optionsOf(s: RegServer): CatalogOption[] {
  const out: CatalogOption[] = []
  const pub = publisherOf(s.name)
  ;(s.remotes ?? []).forEach((r, i) => {
    const kind = r.type === 'sse' ? 'sse' : 'streamable-http'
    let u: URL
    try {
      u = new URL(r.url)
    } catch {
      return
    }
    const host = u.hostname
    const headers = vars(r.headers, 'header')
    // Platzhalter in der URL ({tenant} o. Ä.) kann Leitstand nicht füllen
    const unsupported = /[{}]/.test(r.url)
      ? t('The address contains placeholders. Please enter it by hand.')
      : kind === 'sse'
        ? t('{product} only connects via Streamable HTTP; please add SSE the other way.', { product: PRODUCT_NAME })
        : !allowLocal && (u.protocol !== 'https:' || privateHost(host))
          ? t('Only https addresses on public hosts are set up from the catalog.')
          : headers.problem
    out.push({
      id: `remote:${i}`,
      kind: 'remote',
      label: kind === 'sse' ? t('Remote server (SSE)') : t('Remote server'),
      url: r.url,
      command: null,
      args: [],
      version: s.version ?? null,
      inputs: headers.inputs,
      fromPublisher: !!pub.domain && (host === pub.domain || host.endsWith(`.${pub.domain}`)),
      unsupported
    })
  })
  ;(s.packages ?? []).forEach((p, i) => {
    const runtime = argWords(p.runtimeArguments)
    const pkgArgs = argWords(p.packageArguments)
    const env = vars(p.environmentVariables, 'env')
    const ver = p.version && p.version !== 'latest' ? p.version : null
    const hint = p.runtimeHint ?? null
    let command: string | null = null
    let args: string[] = []
    let problem: string | null = null
    // Befehl und Laufzeit-Argumente nur aus einer festen Liste: Registry-Daten dürfen weder den Befehl wählen (runtimeHint „sh“)
    // noch die Paketquelle umlenken (--package, --from) oder Docker-Rechte setzen (--privileged, -v, --network)
    const odd = (ok: Set<string>) => runtime.words.filter((w) => !ok.has(w))
    if (p.registryType === 'npm') {
      command = 'npx'
      if (hint && hint !== 'npx') problem = t('Starts via “{hint}” instead of {expected}. Please set it up by hand.', { hint, expected: 'npx' })
      else if (odd(NPM_RUNTIME_OK).length) problem = t('Unusual start options ({options}). Please set it up by hand.', { options: odd(NPM_RUNTIME_OK).join(' ') })
      args = ['-y', ver ? `${p.identifier}@${ver}` : p.identifier, ...pkgArgs.words]
    } else if (p.registryType === 'pypi') {
      command = 'uvx'
      if (hint && hint !== 'uvx') problem = t('Starts via “{hint}” instead of {expected}. Please set it up by hand.', { hint, expected: 'uvx' })
      else if (runtime.words.length) problem = t('Unusual start options ({options}). Please set it up by hand.', { options: runtime.words.join(' ') })
      args = [ver ? `${p.identifier}==${ver}` : p.identifier, ...pkgArgs.words]
    } else if (p.registryType === 'oci') {
      command = 'docker'
      if (hint && hint !== 'docker') problem = t('Starts via “{hint}” instead of {expected}. Please set it up by hand.', { hint, expected: 'docker' })
      else if (odd(OCI_RUNTIME_OK).length) problem = t('{product} does not set up Docker options ({options}). Please check by hand.', { product: PRODUCT_NAME, options: odd(OCI_RUNTIME_OK).join(' ') })
      const image = ver && !p.identifier.includes(':') && !p.identifier.includes('@') ? `${p.identifier}:${ver}` : p.identifier
      // -e NAME setzt Leitstand beim Installieren nur für Variablen mit Wert (siehe dockerEnvFlags)
      args = ['run', '-i', '--rm', image, ...pkgArgs.words]
    }
    if (/^-/.test(p.identifier) || /\s/.test(p.identifier)) problem = t('Invalid package name.')
    const stdio = (p.transport?.type ?? 'stdio') === 'stdio'
    const missing = [...runtime.missing, ...pkgArgs.missing]
    out.push({
      id: `package:${i}`,
      kind: 'package',
      registryType: p.registryType,
      label: p.registryType === 'npm' ? t('npm package (local)') : p.registryType === 'pypi' ? t('Python package (local)') : p.registryType === 'oci' ? t('Docker image (local)') : t('{type} package', { type: p.registryType }),
      url: null,
      command,
      args,
      version: p.version ?? s.version ?? null,
      identifier: p.identifier,
      inputs: env.inputs,
      fromPublisher: false,
      unsupported: !command
        ? t('{product} cannot set up packages from “{type}” yet.', { product: PRODUCT_NAME, type: p.registryType })
        : !stdio
          ? t('This package starts its own HTTP server. Please set it up by hand.')
          : missing.length
            ? t('Needs values at startup ({missing}). Please set it up by hand.', { missing: missing.join(', ') })
            : (problem ?? env.problem)
    })
  })
  // Sehr viele Remotes (z. B. ein Server je Unterdienst): streamable vor SSE, höchstens 8 Wege
  const remotes = out.filter((o) => o.kind === 'remote').sort((a, b) => Number(a.label.includes('SSE')) - Number(b.label.includes('SSE')))
  return [...remotes.slice(0, 8), ...out.filter((o) => o.kind === 'package')]
}

/** Anzeigename: eigener Titel, sonst der letzte Namensteil; bei „mcp“/„server“ die Marke aus der Domain (com.notion/mcp → Notion). */
function titleOf(s: RegServer, pub: ReturnType<typeof publisherOf>): string {
  if (s.title?.trim()) return s.title.trim()
  const last = s.name.split('/').pop() ?? s.name
  if (/^(mcp|server|mcp-server|remote)$/i.test(last)) {
    const brand = pub.kind === 'github' ? pub.label.split('/')[1] : pub.domain?.split('.').slice(-2, -1)[0]
    if (brand) return brand.charAt(0).toUpperCase() + brand.slice(1)
  }
  return last
}

function entryOf(item: RegItem): CatalogEntry | null {
  const s = item.server
  if (!s?.name) return null
  const meta = item._meta?.['io.modelcontextprotocol.registry/official']
  if (meta?.status && meta.status !== 'active') return null
  const pub = publisherOf(s.name)
  return {
    id: `${s.name}@${s.version ?? ''}`,
    name: s.name,
    title: titleOf(s, pub),
    description: s.description ?? '',
    version: s.version ?? null,
    publisher: pub.label,
    publisherKind: pub.kind,
    repository: s.repository?.url && /^https:\/\//.test(s.repository.url) ? s.repository.url : null,
    website: s.websiteUrl && /^https:\/\//.test(s.websiteUrl) ? s.websiteUrl : null,
    options: optionsOf(s)
  }
}

async function fetchPage(search: string, cursor: string | null, limit: number): Promise<CatalogPage> {
  const key = `${search}|${cursor ?? ''}|${limit}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.page
  const u = new URL(`${REGISTRY}/v0.1/servers`)
  u.searchParams.set('version', 'latest')
  u.searchParams.set('limit', String(limit))
  if (search) u.searchParams.set('search', search)
  if (cursor) u.searchParams.set('cursor', cursor)
  const r = await fetch(u, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } })
  if (!r.ok) throw new Error(t('MCP Registry responded with {status}', { status: r.status }))
  const data = (await r.json()) as { servers?: RegItem[]; metadata?: { nextCursor?: string } }
  const entries = (data.servers ?? []).map(entryOf).filter((e): e is CatalogEntry => !!e)
  const page: CatalogPage = { entries, nextCursor: data.metadata?.nextCursor ?? null }
  cache.set(key, { at: Date.now(), page })
  // Begrenzt: älteste Suche fliegt raus
  if (cache.size > 100) cache.delete(cache.keys().next().value!)
  return page
}

/** Namensteile des Herausgebers für den Abgleich mit einem Dienstnamen (GitHub: nur das Konto). */
const publisherWords = (e: CatalogEntry): string[] =>
  (e.publisherKind === 'github' ? [e.publisher.split('/')[1] ?? ''] : e.publisher.split('.')).map((w) => w.toLowerCase())

/** Rang für Vorschläge: Anbieter-Server mit Remote vorn, dann alles mit nutzbarem Weg. */
const rank = (e: CatalogEntry) => (e.options.some((o) => o.fromPublisher) ? 0 : e.options.some((o) => !o.unsupported) ? 1 : 2)

export async function searchCatalog(query: string, cursor?: string | null): Promise<CatalogPage> {
  const q = query.trim().slice(0, 100)
  if (q) {
    const page = await fetchPage(q, cursor ?? null, 30)
    // Vom Dienst selbst (Herausgeber enthält den Suchbegriff) zuerst, dann nach nutzbarem Weg
    const term = q.toLowerCase()
    const own = (e: CatalogEntry) => (publisherWords(e).includes(term) ? 0 : 1)
    return { ...page, entries: [...page.entries].sort((a, b) => own(a) - own(b) || rank(a) - rank(b)) }
  }
  // Ohne Suchbegriff: Vorschläge (je Dienst der beste Treffer, Anbieter zuerst)
  const results = await Promise.allSettled(FEATURED.map((f) => fetchPage(f, null, 50)))
  const seen = new Set<string>()
  const entries: CatalogEntry[] = []
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return
    const term = FEATURED[i]
    // Nur vom Dienst selbst (Herausgeber = notion.com, github.com/github …), keine Drittanbieter-Gateways
    const own = (e: CatalogEntry) => publisherWords(e).includes(term)
    const best = [...r.value.entries].filter(own).sort((a, b) => rank(a) - rank(b))[0]
    if (best && rank(best) < 2 && !seen.has(best.name)) {
      seen.add(best.name)
      entries.push(best)
    }
  })
  if (!entries.length && results.every((r) => r.status === 'rejected')) throw new Error(t('MCP Registry not reachable'))
  return { entries, nextCursor: null }
}

/** Connector-Name aus dem Registry-Namen: kleingeschrieben, nur erlaubte Zeichen, frei. */
export function connectorNameFor(registryName: string, taken: Set<string>): string {
  const last = registryName.split('/').pop() ?? registryName
  const ns = registryName.split('/')[0]?.split('.') ?? []
  const base0 = ['mcp', 'server', 'mcp-server'].includes(last.toLowerCase()) && ns.length >= 2 ? (ns[0] === 'io' && ns[1] === 'github' ? (ns[2] ?? last) : ns[ns.length - 1]) : last
  let base = base0
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-?mcp(-server)?$/, '')
    .replace(/__+/g, '_')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 34)
  if (!base || base === 'leitstand') base = 'connector'
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`
  return name
}

/** Fragt den entfernten Server ohne Zugangsdaten an: 401 mit Bearer-Hinweis → OAuth. */
export async function detectOAuth(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'leitstand', version: '1' } } })
    })
    await r.body?.cancel().catch(() => undefined)
    return r.status === 401 && /bearer/i.test(r.headers.get('www-authenticate') ?? '')
  } catch {
    return false
  }
}

/** Eintrag frisch aus der Registry (Cache nach Möglichkeit): die Option kommt nie aus dem Renderer. */
async function resolveEntry(name: string, version: string | null): Promise<CatalogEntry | null> {
  for (const { page } of cache.values()) {
    const e = page.entries.find((x) => x.name === name && (!version || x.version === version))
    if (e) return e
  }
  const r = await fetch(`${REGISTRY}/v0.1/servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version || 'latest')}`, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } })
  if (!r.ok) return null
  return entryOf((await r.json()) as RegItem)
}

/** Endgültige Werte: Vorlage füllen, feste Werte übernehmen, leere weglassen. */
export function filledValues(opt: CatalogOption, values: Record<string, string>): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const i of opt.inputs) {
    const raw = (values[i.name] ?? '').trim() || i.default || ''
    const value = i.fixed ?? (i.template ? (raw ? i.template.replace(/\{[^{}]+\}/, () => raw) : '') : raw)
    if (value) out.push({ key: i.name, value })
  }
  return out
}

/** Docker: -e NAME nur für Variablen mit Wert, direkt nach „run -i --rm“. */
export function dockerEnvFlags(opt: CatalogOption, env: { key: string }[]): string[] {
  if (opt.registryType !== 'oci') return opt.args
  return [...opt.args.slice(0, 3), ...env.flatMap((e) => ['-e', e.key]), ...opt.args.slice(3)]
}

/** Legt den Connector aus einem Katalog-Eintrag an. Startet nichts; Prüfen/Anmelden folgt auf Klick in der Oberfläche. */
export async function installFromCatalog(input: CatalogInstallInput): Promise<{ connector: ConnectorView; needsSignIn: boolean }> {
  const entry = await resolveEntry(input.registryName, input.version ?? null)
  const opt = entry?.options.find((o) => o.id === input.optionId)
  if (!entry || !opt) throw new Error(t('Entry no longer in the MCP Registry. Please search again.'))
  if (opt.unsupported) throw new Error(opt.unsupported)
  for (const i of opt.inputs) if (i.required && !i.fixed && !((input.values[i.name] ?? '').trim() || i.default)) throw new Error(t('Please enter “{name}”', { name: i.name }))
  const taken = new Set(listConnectors().map((c) => c.name))
  const name = input.name?.trim() || connectorNameFor(entry.name, taken)
  const entries = filledValues(opt, input.values)
  const origin = { kind: 'registry' as const, label: entry.name, verified: entry.publisherKind !== 'other' }
  if (opt.kind === 'remote') {
    const needsSignIn = entries.length === 0 && (await detectOAuth(opt.url!))
    const connector = saveConnector({ name, transport: 'http', url: opt.url, headers: entries, auth: needsSignIn ? 'oauth' : 'none' }, origin)
    return { connector, needsSignIn }
  }
  const connector = saveConnector({ name, transport: 'stdio', command: opt.command, args: dockerEnvFlags(opt, entries), env: entries }, origin)
  return { connector, needsSignIn: false }
}
