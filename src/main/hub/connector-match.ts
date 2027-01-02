// Which connectors of two of the user's computers are the same one? The name alone does not say: two computers can use one name for
// different servers, or two names for one. Compared are fingerprints made with a random value per comparison, so that addresses
// and keys stay where they are until the user has chosen what goes over (handoff/connector-share.ts).
import { createHmac, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { connectorService, connectorTitle } from '@shared/connector-accounts'
import { secretArgIndexes } from './connector-import'
import { isSingleSignIn, twinsOf } from './connector-outbox'
import { connectorSecrets, listConnectors, startArgs } from './connectors'

export interface Comparable {
  name: string
  account: string
  service: string
  transport: 'http' | 'sse' | 'stdio'
  url: string | null
  command: string | null
  args: string[]
  headers: Record<string, string>
  env: Record<string, string>
  auth: 'none' | 'oauth'
}

export interface Fingerprint {
  name: string
  account: string
  service: string
  local: boolean
  /** Server (host) or program */
  place: string
  /** Full address without keys */
  address: string
  /** Keys, variables, all arguments */
  values: string
  /** It has a key of its own, so equal values mean the same access */
  keyed: boolean
}

/** As sent to the other computer: no address, no value. */
export interface ListedConnector extends Fingerprint {
  id: string
  title: string
  /** The one it came from or went to on the computer that asks */
  twin: string | null
  /** false = still has to be released here, so it does not go on */
  ready: boolean
  /** A copy needs a sign-in of its own */
  signIn: boolean
  /** The provider only keeps the latest sign-in */
  single: boolean
}

/** One home folder → another; only at the start of a path, never in the middle of one. */
export function homeMapper(from: string, to: string): (v: string) => string {
  if (!from || from === '/' || from === to) return (v) => v
  const re = new RegExp(`(^|[=:,;\\s"'])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[/:,;\\s"'])`, 'g')
  return (v) => v.replace(re, (_, before: string) => before + to)
}

/** Programs that only start another one: what counts is the package or script behind them */
const LAUNCHERS = new Set(['npx', 'npm', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'node', 'deno', 'uv', 'uvx', 'pipx', 'python', 'python3', 'docker'])
const SUBCOMMANDS = new Set(['run', 'exec', 'x', 'dlx', 'tool', 'start'])
const baseName = (v: string): string => v.split(/[/\\]/).pop()!.replace(/\.(exe|cmd)$/i, '')
const withoutVersion = (v: string): string => v.replace(/^((?:@[\w.-]+\/)?[\w.-]+)@[\w.^~*-]+$/, '$1')

function program(command: string, args: string[]): string {
  const name = baseName(command)
  if (!LAUNCHERS.has(name)) return name
  const main = args.find((a) => !a.startsWith('-') && !SUBCOMMANDS.has(a))
  return main ? (/^[/~.]|^[A-Za-z]:\\/.test(main) ? baseName(main) : withoutVersion(main)) : name
}

const sorted = (o: Record<string, string>, key = (k: string) => k): string[][] => Object.entries(o).map(([k, v]) => [key(k), v]).sort((a, b) => (a[0] < b[0] ? -1 : 1))

export function fingerprintOf(c: Comparable, nonce: string): Fingerprint {
  const hash = (...v: unknown[]) => createHmac('sha256', nonce).update(JSON.stringify(v)).digest('base64url')
  const tilde = homeMapper(homedir(), '~')
  const base = { name: c.name, account: c.account.toLowerCase(), service: connectorService(c), local: c.transport === 'stdio' }
  if (c.transport === 'stdio') {
    // Keys hidden in arguments when a connector was handed over (CONNECTOR_ARG_1) count as the arguments they were
    const args = startArgs(c.args, c.env).map(tilde)
    const env = sorted(c.env).filter(([k]) => !k.startsWith('CONNECTOR_ARG_')).map(([k, v]) => [k, tilde(v)])
    const place = program(c.command ?? '', args)
    const secret = new Set(secretArgIndexes(args))
    return { ...base, place: hash(place), address: hash(place, args.map((a, i) => (secret.has(i) ? '' : withoutVersion(a)))), values: hash(args, env), keyed: env.length > 0 || secret.size > 0 }
  }
  let [host, path] = [c.url ?? '', '']
  const [which, keys]: string[][][] = [[], []]
  try {
    const u = new URL(c.url ?? '')
    ;[host, path] = [u.host.toLowerCase(), u.pathname.replace(/\/+$/, '')]
    // "?project=a" is another server, "?api_key=a" another key
    for (const [k, v] of u.searchParams) (/token|key|secret|password|auth/i.test(k) ? keys : which).push([k, v])
  } catch {
    /* compared as it is */
  }
  const headers = sorted(c.headers, (k) => k.toLowerCase())
  return { ...base, place: hash(host), address: hash(host, path, which.sort()), values: hash(keys.sort(), headers), keyed: c.auth === 'none' && (headers.length > 0 || keys.length > 0) }
}

const otherAccount = (a: Fingerprint, b: Fingerprint): boolean => !!a.account && !!b.account && a.account !== b.account

/** Surely the same connector, maybe with other keys: the same address, and the same name, account or access. */
export function isSame(a: Fingerprint, b: Fingerprint): boolean {
  if (a.local !== b.local || a.address !== b.address || otherAccount(a, b)) return false
  if (a.name === b.name || (!!a.account && a.account === b.account && a.service === b.service)) return true
  // Under another name. With a sign-in nobody can see whose it is, so there the account name decides
  return a.values === b.values && (a.account === b.account || (a.keyed && b.keyed))
}

/** Could be the same: only the user can tell. */
const maybeSame = (a: Fingerprint, b: Fingerprint): boolean => a.local === b.local && !otherAccount(a, b) && (a.address === b.address || (a.name === b.name && a.place === b.place))

/** Here with everything that is filled in. Values that cannot be read equal nothing. */
export function fingerprintsHere(nonce: string): { id: string; print: Fingerprint; readable: boolean }[] {
  return listConnectors().map((c) => {
    const base = { ...c, auth: c.auth ?? ('none' as const) }
    try {
      return { id: c.id, print: fingerprintOf({ ...base, headers: connectorSecrets(c.id, 'header'), env: connectorSecrets(c.id, 'env') }, nonce), readable: true }
    } catch {
      return { id: c.id, print: { ...fingerprintOf({ ...base, headers: {}, env: {} }, nonce), values: randomBytes(16).toString('hex') }, readable: false }
    }
  })
}

// ---------- Comparing two computers ----------

/** What the other computer may know before the user has chosen anything. deviceId = the one it is for. */
export function listForComparing(nonce: string, deviceId: string): ListedConnector[] {
  const prints = new Map(fingerprintsHere(nonce).map((p) => [p.id, p]))
  return listConnectors().map((c) => {
    const p = prints.get(c.id)!
    return {
      ...p.print,
      id: c.id,
      title: connectorTitle(c),
      twin: twinsOf(c.id)[deviceId] ?? null,
      ready: !c.handoffFrom && p.readable,
      // Tokens that do not renew themselves go along
      signIn: c.auth === 'oauth' && !(c.oauth?.signedIn && !c.oauth.hasRefreshToken),
      single: c.auth === 'oauth' && isSingleSignIn(c.url)
    }
  })
}

export interface Offer {
  item: ListedConnector
  /** Title of one over there that could be the same: the user decides */
  maybe: string | null
  /** Another server has this name there */
  nameTaken: boolean
}

export interface Comparison {
  mine: Offer[]
  theirs: Offer[]
  /** On both; what differs stays as it is on each */
  both: number
  different: string[]
}

export function compareLists(mine: ListedConnector[], theirs: ListedConnector[]): Comparison {
  const same = (m: ListedConnector, x: ListedConnector) => m.twin === x.id || x.twin === m.id || isSame(m, x)
  const restMine = mine.filter((m) => !theirs.some((x) => same(m, x)))
  const restTheirs = theirs.filter((x) => !mine.some((m) => same(m, x)))
  const offers = (items: ListedConnector[], rest: ListedConnector[], all: ListedConnector[]): Offer[] =>
    items
      .filter((i) => i.ready)
      .map((item) => ({
        item,
        maybe: rest.find((o) => maybeSame(o, item))?.title ?? null,
        nameTaken: all.some((o) => o.name === item.name)
      }))
  const shared = mine.filter((m) => !restMine.includes(m))
  return {
    mine: offers(restMine, restTheirs, theirs),
    theirs: offers(restTheirs, restMine, mine),
    both: shared.length,
    different: shared.filter((m) => !theirs.some((x) => same(m, x) && x.address === m.address && x.values === m.values)).map((m) => m.title)
  }
}
