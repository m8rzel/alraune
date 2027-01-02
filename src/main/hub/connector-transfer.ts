// A connector on its way to another computer of the same user: what goes along, and how it is created there. Keys, headers and
// environment values go along (how it travels: handoff/connector-share.ts). This computer's own OAuth sign-in never does, because
// refreshing it on two computers would sign both out; the other one gets a sign-in of its own that was made for it here
// (connector-oauth.ts). Nothing here may log a payload.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { connectorHandoffNoteKey, connectorPinKey, type ConnectorClientMode, type ConnectorHandoffNote } from '@shared/api/hub'
import { cleanAccountLabel, connectorService } from '@shared/connector-accounts'
import { t } from '@shared/i18n'
import { getRepo } from '../context'
import { findBinary } from '../harness/util'
import { missingHere } from './connector-errors'
import { secretArgIndexes, urlSecretReason } from './connector-import'
import { fingerprintOf, fingerprintsHere, homeMapper, isSame } from './connector-match'
import { adoptSignIn, readSignIn, type SignIn } from './connector-oauth'
import { isConfirming, isSingleSignIn, noteSingleSignIn, noteTwin, signInSlot, twinHere } from './connector-outbox'
import { connectorRow, connectorSecrets, getAuthMeta, getConnector, getConnectorSecret, listConnectors, saveConnector } from './connectors'

export interface SentConnector {
  /** ID over there: sent or fetched twice, it is still the same one */
  id: string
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
  /** Own client of an OAuth app; belongs to the app at the provider, not to a sign-in */
  client: { mode: ConnectorClientMode; id: string | null; secret: string | null } | null
  /** Sign-in made for the other computer, null = it has to sign in itself */
  signIn: SignIn | null
  /** The provider only keeps the latest sign-in */
  single: boolean
  enabled: boolean
  scope: 'all' | 'only'
  projects: string[]
  /** Projects it is switched off in */
  offProjects: string[]
  disabledTools: string[]
  offHarnesses: string[]
  pin: { floating: string; fixed: string; label: string } | null
  /** Home folder over there and the paths that exist there: the other computer says which ones it lacks */
  home: string
  paths: string[]
}

export type ReceiveResult = 'added' | 'exists'

// ---------- Sending side ----------

const REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/
const SECRET_HEADER = /^[^:=\s]*(auth|token|key|secret|cookie)[^:=\s]*:\s*\S/i

/**
 * Arguments are stored readable. What looks like a key in them (typed by hand here) arrives over there as an encrypted
 * variable; ${NAME} is filled in again right before the start, as with pasted connectors.
 */
function hideArgs(args: string[], env: Record<string, string>, keep: string | undefined): string[] {
  const secret = new Set(secretArgIndexes(args))
  let n = 0
  return args.map((a, i) => {
    if (a === keep || REFERENCE.test(a)) return a
    const m = /^(-{1,2}[\w.-]+=|[A-Za-z_]\w*=)([\s\S]+)$/.exec(a)
    const inUrl = (v: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !!urlSecretReason(v)
    if (!secret.has(i) && !inUrl(a) && !(m && (inUrl(m[2]) || SECRET_HEADER.test(m[2]))) && !SECRET_HEADER.test(a)) return a
    // The name in front stays readable, but only if it is one and not the first part of a key that ends in "="
    const prefix = m && !/^=+$/.test(m[2]) && !secretArgIndexes([m[1].slice(0, -1)]).length ? m[1] : ''
    let name: string
    do name = `CONNECTOR_ARG_${++n}`
    while (name in env)
    env[name] = a.slice(prefix.length)
    return `${prefix}\${${name}}`
  })
}

/** Absolute paths in arguments and values, also behind "--root=" and in lists like "/a:/b". */
const pathsIn = (v: string): string[] => [v, ...v.split(/[=:,;]/)].filter((p) => p.length > 1 && isAbsolute(p))

/** Reads and decrypts a connector for sending. Throws if the values cannot be read. */
export function packConnector(id: string, deviceId: string): SentConnector {
  const c = getConnector(id)
  const meta = getAuthMeta(id)
  const pin = getRepo().getSetting<SentConnector['pin']>(connectorPinKey(id), null)
  const env = connectorSecrets(id, 'env')
  const paths = [...new Set([...c.args, ...Object.values(env)].flatMap(pathsIn))].filter((p) => existsSync(p))
  const args = hideArgs(c.args, env, pin?.fixed)
  // A sign-in that does not renew itself can be used in two places
  const own = c.auth === 'oauth' ? readSignIn(id) : null
  return {
    id,
    name: c.name,
    account: c.account,
    service: c.service,
    transport: c.transport,
    url: c.url,
    command: c.command,
    args,
    headers: connectorSecrets(id, 'header'),
    env,
    auth: c.auth ?? 'none',
    client: c.auth === 'oauth' ? { mode: meta.clientId ? 'own' : (meta.clientMode ?? 'auto'), id: meta.clientId ?? null, secret: meta.clientId ? getConnectorSecret(id, 'client', 'secret') : null } : null,
    signIn: c.auth === 'oauth' ? ((isConfirming(id) ? null : readSignIn(id, signInSlot(deviceId))) ?? (own && !own.tokens.refresh_token ? own : null)) : null,
    single: isSingleSignIn(c.url),
    enabled: c.enabled,
    scope: c.scope,
    projects: c.onlyIn,
    offProjects: c.offIn,
    disabledTools: c.disabledTools,
    offHarnesses: c.offHarnesses,
    pin,
    home: homedir(),
    paths
  }
}

// ---------- Receiving side ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const isStringMap = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every((x) => typeof x === 'string')
const isText = (v: unknown): v is string => typeof v === 'string'
const isTextOrNull = (v: unknown): v is string | null => v === null || isText(v)

export const isSignIn = (v: unknown): v is SignIn =>
  isObj(v) && isObj(v.tokens) && isText(v.tokens.access_token) && (v.client === null || (isObj(v.client) && isText(v.client.client_id)))

function parseSent(v: unknown): SentConnector {
  const ok =
    isObj(v) &&
    [v.id, v.name, v.account, v.service, v.home].every(isText) &&
    ['http', 'sse', 'stdio'].includes(v.transport as string) &&
    isTextOrNull(v.url) &&
    isTextOrNull(v.command) &&
    [v.args, v.projects, v.offProjects, v.disabledTools, v.offHarnesses, v.paths].every(isStrings) &&
    isStringMap(v.headers) &&
    isStringMap(v.env) &&
    ['none', 'oauth'].includes(v.auth as string) &&
    (v.client === null || (isObj(v.client) && isText(v.client.mode) && isTextOrNull(v.client.id) && isTextOrNull(v.client.secret))) &&
    (v.signIn === null || (v.auth === 'oauth' && isSignIn(v.signIn))) &&
    [v.enabled, v.single].every((x) => typeof x === 'boolean') &&
    ['all', 'only'].includes(v.scope as string) &&
    (v.pin === null || (isObj(v.pin) && [v.pin.floating, v.pin.fixed, v.pin.label].every(isText)))
  if (!ok) throw new Error(t('The connector arrived incomplete.'))
  return v as unknown as SentConnector
}

/** Is it here already, under whatever name? */
function alreadyHere(c: SentConnector, deviceId: string): string | null {
  const twin = twinHere(deviceId, c.id)
  if (twin && listConnectors().some((x) => x.id === twin)) return twin
  const nonce = randomBytes(32).toString('hex')
  const sent = fingerprintOf(c, nonce)
  return fingerprintsHere(nonce).find((x) => isSame(sent, x.print))?.id ?? null
}

/** Another server already has the name, or the account of that service: the new one gets a number, the one here stays as it is. */
function freeNames(c: SentConnector): { name: string; service: string | undefined } {
  const all = listConnectors()
  const numbered = (base: string, taken: (v: string) => boolean) => {
    let v = base
    for (let i = 2; taken(v); i++) v = `${base.slice(0, 40 - String(i).length - 1)}-${i}`
    return v
  }
  const name = numbered(c.name, (n) => all.some((x) => x.name === n))
  const service = /^[a-z0-9_-]{1,40}$/.test(c.service) ? c.service : c.account ? c.name : undefined
  if (!service || !c.account) return { name, service }
  const label = c.account.toLowerCase()
  return { name, service: numbered(service, (v) => all.some((x) => connectorService(x) === v && x.account.toLowerCase() === label)) }
}

/**
 * Creates a connector from another computer of the user. Nothing existing is changed and nothing is started or installed.
 * approve: this computer does not let others control it, so the address or command is released here first.
 */
export function receiveConnector(raw: unknown, from: string, approve: boolean, deviceId: string): { result: ReceiveResult; id: string | null } {
  const sent = parseSent(raw)
  const map = homeMapper(sent.home, homedir())
  const mapAll = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, map(v)]))
  const c: SentConnector = { ...sent, account: cleanAccountLabel(sent.account), command: sent.command && map(sent.command), args: sent.args.map(map), env: mapAll(sent.env) }
  const here = alreadyHere(c, deviceId)
  if (here) return noteTwin(here, deviceId, c.id), { result: 'exists', id: null }
  const repo = getRepo()
  const { name, service } = freeNames(c)
  const entries = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({ key, value }))
  const id = repo.db.transaction((): string => {
    const saved = saveConnector(
      {
        name,
        account: c.account,
        transport: c.transport,
        url: c.url,
        command: c.command,
        args: c.args,
        headers: entries(c.headers),
        env: entries(c.env),
        enabled: c.enabled && !approve,
        auth: c.auth,
        ...(c.client ? { oauthClientMode: c.client.mode, oauthClientId: c.client.id, oauthClientSecret: c.client.secret } : {})
      },
      { kind: 'device', label: from.slice(0, 200), verified: false },
      service
    )
    const lacks = c.transport === 'stdio' ? missingHere(c.command ?? '', commandExists(c.command ?? ''), c.paths.map(map).filter((p) => !existsSync(p))) : null
    repo.db
      .prepare('UPDATE hub_connectors SET scope = ?, disabled_tools = ?, off_harnesses = ?, status = ?, status_detail = ? WHERE id = ?')
      .run(c.scope, JSON.stringify(c.disabledTools), JSON.stringify(c.offHarnesses), lacks ? 'error' : 'unknown', lacks, saved.id)
    // Projects that do not exist here stay out; "only selected" never widens to all
    if (c.scope === 'only') {
      const add = repo.db.prepare("INSERT OR REPLACE INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'only')")
      for (const p of new Set(c.projects)) if (repo.getProject(p)) add.run(saved.id, p)
    } else {
      const off = repo.db.prepare("INSERT OR REPLACE INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'off')")
      for (const p of new Set(c.offProjects)) if (repo.getProject(p)) off.run(saved.id, p)
    }
    noteTwin(saved.id, deviceId, c.id)
    if (c.single && c.url) noteSingleSignIn(c.url)
    if (c.signIn) adoptSignIn(saved.id, c.signIn)
    if (c.pin) repo.setSetting(connectorPinKey(saved.id), c.pin)
    if (approve) repo.setSetting(connectorHandoffNoteKey(saved.id), { from, at: connectorRow(saved.id).created_at, headers: [], env: [], complete: true } satisfies ConnectorHandoffNote)
    return saved.id
  })()
  repo.addEvent('connector.received', { connectorId: id, name, from })
  return { result: 'added', id }
}

const commandExists = (command: string): boolean => (/[/\\]/.test(command) ? existsSync(command) : !!findBinary(command))
