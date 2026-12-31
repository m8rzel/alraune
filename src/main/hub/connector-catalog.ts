// Connector catalog from the official MCP registry (registry.modelcontextprotocol.io, public, no key).
// Search, translate entries into installation routes (remote server or package as a local command) and install:
// values are stored encrypted in the connector, remote servers with OAuth sign in via Leitstand.
// Third-party code never runs when searching or installing, only when the user checks or a thread uses the connector.
import type { CatalogEntry, CatalogInputField, CatalogInstallInput, CatalogOption, CatalogPage, ConnectorView } from '@shared/api/hub'
import { listConnectors, saveConnector } from './connectors'
import { accountConnectorName, cleanAccountLabel, connectorService } from '@shared/connector-accounts'
import { PRODUCT_NAME } from '@shared/brand'
import { googleCatalog, googleCatalogEntry } from './google-connectors'
import { t } from '@shared/i18n'
import type { RawEntry } from './connector-paste-parse'

// Test instances (LEITSTAND_TEST) may use a fake registry; otherwise always the official one
const TEST_REGISTRY = process.env.LEITSTAND_TEST === '1' ? process.env.LEITSTAND_CATALOG_URL : undefined
let REGISTRY = TEST_REGISTRY || 'https://registry.modelcontextprotocol.io'
/** Remote servers only via https on public hosts – except with a fake registry (tests, local test servers). */
let allowLocal = !!TEST_REGISTRY
/** Tests only: a different registry (fake server). */
export function setCatalogBase(url: string, opts: { allowLocal?: boolean } = {}): void {
  REGISTRY = url.replace(/\/$/, '')
  allowLocal = opts.allowLocal ?? true
  cache.clear()
}

const CACHE_MS = 10 * 60_000
const cache = new Map<string, { at: number; page: CatalogPage }>()

/** Suggestions without a search term: well-known services, per search the best hit from the provider itself. */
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
  /** Fixed value or template with a placeholder, e.g. "Bearer {api_key}" */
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

/** Publisher from the namespace: com.notion/mcp → notion.com (domain verified), io.github.user/x → GitHub account. */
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
    // Leitstand cannot fill placeholders ({path} or similar)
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

/** Inputs; a `value` with exactly one placeholder becomes a template (the user fills the placeholder), without a placeholder a fixed value. */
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

/** Private or local host (LAN, loopback, link-local) – not offered from the catalog. */
export function privateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  // IPv6 literal: loopback, unspecified, ULA, link-local and IPv4-mapped (::ffff:…) – only for addresses, never for names
  if (h.includes(':')) return h === '::1' || h === '::' || /^f[cd]/.test(h) || h.startsWith('fe80') || h.startsWith('::ffff:')
  return h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h)
}

const NPM_RUNTIME_OK = new Set(['-y', '--yes'])
const OCI_RUNTIME_OK = new Set(['-i', '--rm', '--init'])

/** Installation routes of an entry; whatever Leitstand cannot set up without manual work is listed in `unsupported`. */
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
    // Leitstand cannot fill placeholders in the URL ({tenant} or similar)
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
    // Command and runtime arguments only from a fixed list: registry data may neither choose the command (runtimeHint "sh")
    // nor redirect the package source (--package, --from) or set Docker privileges (--privileged, -v, --network)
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
      // Leitstand sets -e NAME at install time only for variables with a value (see dockerEnvFlags)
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
  // Very many remotes (e.g. one server per sub-service): streamable before SSE, at most 8 routes
  const remotes = out.filter((o) => o.kind === 'remote').sort((a, b) => Number(a.label.includes('SSE')) - Number(b.label.includes('SSE')))
  return [...remotes.slice(0, 8), ...out.filter((o) => o.kind === 'package')]
}

/** server.json of a repo (same format as the registry) as entries for "Paste a link or configuration". */
export function catalogRaw(server: Record<string, unknown>): RawEntry[] {
  if (typeof server.name !== 'string' || !(Array.isArray(server.packages) || Array.isArray(server.remotes))) return []
  let options: CatalogOption[]
  try {
    options = optionsOf(server as unknown as RegServer)
  } catch {
    return [] // foreign file in an unexpected form
  }
  return options
    .filter((o) => !o.unsupported)
    .map((o) => {
      const value = (i: CatalogInputField) => i.fixed ?? i.template?.replace(/\{([^{}]+)\}/, '<$1>') ?? i.default ?? ''
      const env = o.inputs.filter((i) => i.target === 'env').map((i): [string, string] => [i.name, value(i)])
      return {
        name: null,
        command: o.command,
        args: o.registryType === 'oci' ? dockerEnvFlags(o, env.map(([key]) => ({ key }))) : o.args,
        env,
        headers: o.inputs.filter((i) => i.target === 'header').map((i): [string, string] => [i.name, value(i)]),
        url: o.url,
        type: '',
        inputs: new Map(),
        says: new Map(o.inputs.map((i) => [i.name, i.required ? ('required' as const) : ('optional' as const)]))
      }
    })
}

/** Display name: own title, otherwise the last name part; for "mcp"/"server" the brand from the domain (com.notion/mcp → Notion). */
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
  // Bounded: the oldest search is dropped
  if (cache.size > 100) cache.delete(cache.keys().next().value!)
  return page
}

/** Name parts of the publisher for matching against a service name (GitHub: only the account). */
const publisherWords = (e: CatalogEntry): string[] =>
  (e.publisherKind === 'github' ? [e.publisher.split('/')[1] ?? ''] : e.publisher.split('.')).map((w) => w.toLowerCase())

/** Rank for suggestions: provider servers with a remote first, then everything with a usable route. */
const rank = (e: CatalogEntry) => (e.options.some((o) => o.fromPublisher) ? 0 : e.options.some((o) => !o.unsupported) ? 1 : 2)

export async function searchCatalog(query: string, cursor?: string | null): Promise<CatalogPage> {
  const q = query.trim().slice(0, 100)
  if (q) {
    const page = await fetchPage(q, cursor ?? null, 30)
    // From the service itself (publisher contains the search term) first, then by usable route
    const term = q.toLowerCase()
    const own = (e: CatalogEntry) => (publisherWords(e).includes(term) ? 0 : 1)
    const google = cursor ? [] : googleCatalog(q)
    const rest = page.entries.filter((e) => !google.some((g) => g.name === e.name))
    return { ...page, entries: [...google, ...rest.sort((a, b) => own(a) - own(b) || rank(a) - rank(b))] }
  }
  // Without a search term: suggestions (per service the best hit, provider first)
  const results = await Promise.allSettled(FEATURED.map((f) => fetchPage(f, null, 50)))
  const seen = new Set<string>()
  const entries: CatalogEntry[] = []
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return
    const term = FEATURED[i]
    // Only from the service itself (publisher = notion.com, github.com/github …), no third-party gateways
    const own = (e: CatalogEntry) => publisherWords(e).includes(term)
    const best = [...r.value.entries].filter(own).sort((a, b) => rank(a) - rank(b))[0]
    if (best && rank(best) < 2 && !seen.has(best.name)) {
      seen.add(best.name)
      entries.push(best)
    }
  })
  if (!entries.length && results.every((r) => r.status === 'rejected')) throw new Error(t('MCP Registry not reachable'))
  return { entries: [...googleCatalog(), ...entries], nextCursor: null }
}

/** Connector name from the registry name: lowercase, only allowed characters, unused. */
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

/** Queries the remote server without credentials: 401 with a Bearer hint → OAuth. */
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

/** Entry fresh from the registry (cache where possible): the option never comes from the renderer. */
export async function catalogEntry(name: string, version: string | null): Promise<CatalogEntry | null> {
  const google = googleCatalogEntry(name)
  if (google) return google
  for (const { page } of cache.values()) {
    const e = page.entries.find((x) => x.name === name && (!version || x.version === version))
    if (e) return e
  }
  const r = await fetch(`${REGISTRY}/v0.1/servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version || 'latest')}`, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } })
  if (!r.ok) return null
  return entryOf((await r.json()) as RegItem)
}

/** Final values: fill the template, take over fixed values, omit empty ones. */
export function filledValues(opt: CatalogOption, values: Record<string, string>): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const i of opt.inputs) {
    const raw = (values[i.name] ?? '').trim() || i.default || ''
    const value = i.fixed ?? (i.template ? (raw ? i.template.replace(/\{[^{}]+\}/, () => raw) : '') : raw)
    if (value) out.push({ key: i.name, value })
  }
  return out
}

/** Docker: -e NAME only for variables with a value, directly after "run -i --rm". */
export function dockerEnvFlags(opt: CatalogOption, env: { key: string }[]): string[] {
  if (opt.registryType !== 'oci') return opt.args
  return [...opt.args.slice(0, 3), ...env.flatMap((e) => ['-e', e.key]), ...opt.args.slice(3)]
}

/** Creates the connector from a catalog entry. Starts nothing; checking/signing in follows on a click in the UI. */
export async function installFromCatalog(input: CatalogInstallInput): Promise<{ connector: ConnectorView; needsSignIn: boolean }> {
  const entry = await catalogEntry(input.registryName, input.version ?? null)
  const opt = entry?.options.find((o) => o.id === input.optionId)
  if (!entry || !opt) throw new Error(t('Entry no longer in the MCP Registry. Please search again.'))
  if (opt.unsupported) throw new Error(opt.unsupported)
  for (const i of opt.inputs) if (i.required && !i.fixed && !((input.values[i.name] ?? '').trim() || i.default)) throw new Error(t('Please enter “{name}”', { name: i.name }))
  const all = listConnectors()
  const taken = new Set(all.map((c) => c.name))
  const account = cleanAccountLabel(input.account)
  // Already connected and a name given: another account of the same service
  const sibling = account ? all.find((c) => c.origin?.kind === 'registry' && c.origin.label === entry.name) : undefined
  const service = sibling ? connectorService(sibling) : undefined
  const name = input.name?.trim() || (service ? accountConnectorName(service, account, taken) : connectorNameFor(entry.name, taken))
  const entries = filledValues(opt, input.values)
  const origin = { kind: 'registry' as const, label: entry.name, verified: entry.publisherKind !== 'other' }
  if (opt.kind === 'remote') {
    // Google lists its tools without a sign-in, so asking the server would not reveal that one is needed
    const needsSignIn = !!googleCatalogEntry(entry.name) || (entries.length === 0 && (await detectOAuth(opt.url!)))
    const connector = saveConnector({ name, transport: 'http', url: opt.url, headers: entries, auth: needsSignIn ? 'oauth' : 'none', account }, origin, service)
    return { connector, needsSignIn }
  }
  const connector = saveConnector({ name, transport: 'stdio', command: opt.command, args: dockerEnvFlags(opt, entries), env: entries, account }, origin, service)
  return { connector, needsSignIn: false }
}
