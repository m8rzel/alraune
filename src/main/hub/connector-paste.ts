// "Paste a link or configuration" (Settings › Connectors › Add connector): reading, storing with the confirmed command
// and the notice about newer versions of pinned packages. Reading keeps secrets from the pasted text here in memory;
// the UI only learns that there is one. Nothing is started: that happens with the check after saving.
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { connectorPinKey, type ConnectorView } from '@shared/api/hub'
import { commandText, fillPaste, type ConnectorUpdate, type PasteAddInput, type PasteResult } from '@shared/connector-paste'
import { t } from '@shared/i18n'
import { getRepo } from '../context'
import { detectOAuth } from './connector-catalog'
import { parseLink, readLink } from './connector-paste-links'
import { distinct, HIDDEN, looksLikeKey, MAX_PASTE, prepare, readPasted, refuse, strayReference, type KeptSecrets, type ParseContext, type Prepared, type RawEntry } from './connector-paste-parse'
import { currentPin, floats, PackageMissing } from './connector-paste-pin'
import { getConnector, listConnectors, saveConnector } from './connectors'

const KEEP_MS = 60 * 60_000
const MAX_KEPT = 10

interface Kept {
  at: number
  result: PasteResult
  secrets: Map<string, KeptSecrets>
  /** Server ID → connector created from it (a corrected entry changes it instead of adding a second one) */
  saved: Map<string, string>
}
const kept = new Map<string, Kept>()

const home = (p: string) => p.replace(/^(~|\$HOME|\$\{HOME\})(?=[/\\]|$)/, () => homedir())
const known = (p: string): boolean => {
  const full = home(p)
  return isAbsolute(full) && existsSync(full)
}

export async function readPaste(text: string): Promise<PasteResult> {
  if (typeof text !== 'string' || !text.trim()) throw new Error(t('Paste a link or a configuration first.'))
  if (text.length > MAX_PASTE) throw new Error(t('The text is too long.'))
  const link = parseLink(text)
  const content = link ? await readLink(link) : null
  const foreign = !!link && link.kind !== 'server'
  const existing = listConnectors()
  const ctx: ParseContext = { foreign, doc: content?.doc ?? '', exists: known, taken: new Set(existing.map((c) => c.name)) }
  const entries: RawEntry[] = content?.entries ?? readPasted(text)
  const found: Prepared[] = distinct(entries.map((e) => prepare(e, ctx)), foreign)
  if (!found.length) throw new Error(t('No MCP server found.'))

  // Same registry question only once, at most a few packages at the same time
  const pins = new Map<string, ReturnType<typeof currentPin>>()
  await Promise.all(
    found.slice(0, 12).map(async ({ server }) => {
      if (server.unsupported || !server.command) return
      const args = server.args.map((a) => a.parts.map((p) => ('text' in p ? p.text : (server.fields.find((f) => f.id === p.field)?.default ?? ''))).join(''))
      const key = commandText(server.command, args)
      if (!pins.has(key)) pins.set(key, currentPin(server.command, args, true))
      try {
        const pin = await pins.get(key)!
        // A package named by a field stays what the user enters
        server.pin = pin && server.args[pin.argIndex].parts.every((p) => 'text' in p) ? pin : null
      } catch (err) {
        if (err instanceof PackageMissing) server.warnings.push(t('The package “{name}” is not in the public registry. Check the spelling.', { name: err.message }))
      }
      if (!server.pin && floats(server.command, args)) server.warnings.push(t('No fixed version could be determined. Every start may load a newer version without asking.'))
    })
  )
  const token = randomUUID()
  const secrets = new Map<string, KeptSecrets>()
  const servers = found.map((p, i) => {
    p.server.id = String(i)
    secrets.set(p.server.id, p.secrets)
    const same = p.server.unsupported ? undefined : existing.find((c) => (c.url ? c.url === p.server.url : !!c.command && c.command === p.server.command && c.args.join('\0') === fillPaste(p.server, {}, false).args.join('\0')))
    if (same) p.server.warnings.push(t('Already connected as “{name}”.', { name: same.name }))
    return p.server
  })
  const result: PasteResult = { token, source: content?.source || null, servers }
  for (const [k, v] of kept) if (Date.now() - v.at > KEEP_MS) kept.delete(k)
  while (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!)
  kept.set(token, { at: Date.now(), result, secrets, saved: new Map() })
  return result
}

/** Chosen folder or file: a full path that exists here. */
function checkedPath(name: string, value: string, kind: 'folder' | 'file'): string {
  const p = home(value)
  if (!isAbsolute(p) || !existsSync(p)) throw new Error(t('“{path}” does not exist. Please choose it again.', { path: value }))
  if (statSync(p).isDirectory() !== (kind === 'folder')) throw new Error(kind === 'folder' ? t('“{name}” needs a folder.', { name }) : t('“{name}” needs a file.', { name }))
  return p
}

export async function addPasted(input: PasteAddInput): Promise<{ connector: ConnectorView; needsSignIn: boolean }> {
  const k = kept.get(input.token)
  const server = k?.result.servers.find((s) => s.id === input.serverId)
  if (!k || !server) throw new Error(t('This entry has expired. Please paste it again.'))
  if (server.unsupported) throw new Error(server.unsupported)
  // Only known fields, as text; compared with what the user saw before paths are completed
  const values: Record<string, string> = {}
  for (const f of server.fields) {
    const v = input.values?.[f.id]
    if (typeof v !== 'string') continue
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(v.trim()) || (f.kind === 'text' && HIDDEN.test(v.trim()))) throw new Error(t('“{name}” contains a line break or an invisible character.', { name: f.name }))
    // Part of the command = stored readable; keys belong into the encrypted variables
    if (f.kind === 'text' && server.args.some((a) => a.parts.some((p) => 'field' in p && p.field === f.id)) && looksLikeKey(v.trim()))
      throw new Error(t('An argument looks like a secret and would be stored in plain text in the database. Please enter it as an environment variable'))
    values[f.id] = v
  }
  if (fillPaste(server, values, input.pinned).shown !== input.confirmed) throw new Error(t('The command has changed. Please check it again.'))
  for (const f of server.fields) {
    const v = (values[f.id] ?? f.default).trim()
    if (v && (f.kind === 'folder' || f.kind === 'file')) values[f.id] = checkedPath(f.name, v, f.kind)
  }
  const filled = fillPaste(server, values, input.pinned)
  if (filled.missing.length) throw new Error(t('Please enter “{name}”', { name: filled.missing[0] }))
  // Entered values can turn a harmless command into a different one
  const why = filled.command ? refuse(filled.command, filled.args) : null
  if (why) throw new Error(why)
  if (strayReference(server.args, (id) => (values[id] ?? server.fields.find((f) => f.id === id)?.default ?? '').trim())) throw new Error(t('Please enter the value itself, not a reference such as {example}.', { example: '${NAME}' }))
  const secrets = k.secrets.get(server.id)
  const withSecrets = (target: 'env' | 'header', l: { key: string; value: string | null }[]) => l.map((e) => ({ key: e.key, value: e.value ?? secrets?.get(`${target}:${e.key}`) ?? null }))
  const headers = withSecrets('header', filled.headers)
  const before = k.saved.get(server.id)
  const id = before && listConnectors().some((c) => c.id === before) ? before : undefined
  const needsSignIn = server.transport === 'http' && headers.length === 0 && (await detectOAuth(server.url!))
  const connector = saveConnector(
    { id, name: input.name.trim(), transport: server.transport, url: filled.url, command: filled.command, args: filled.args, headers, env: withSecrets('env', filled.env), auth: needsSignIn ? 'oauth' : 'none' },
    k.result.source ? { kind: 'source', label: k.result.source, verified: false } : undefined
  )
  k.saved.set(server.id, connector.id)
  if (input.pinned && server.pin) getRepo().setSetting(connectorPinKey(connector.id), { floating: server.pin.floating, fixed: server.pin.fixed, label: server.pin.label } satisfies StoredPin)
  else getRepo().deleteSetting(connectorPinKey(connector.id))
  return { connector, needsSignIn }
}

// ---------- Newer versions of pinned packages ----------

interface StoredPin {
  /** Argument without a version, as it was recognized */
  floating: string
  fixed: string
  label: string
}
const UPDATE_EVERY_MS = 6 * 60 * 60_000
const asked = new Map<string, { at: number; fixed: string; latest: { fixed: string; label: string } | null }>()

export async function connectorUpdates(): Promise<ConnectorUpdate[]> {
  const out = await Promise.all(
    listConnectors().map(async (c): Promise<ConnectorUpdate | null> => {
      const pin = getRepo().getSetting<StoredPin | null>(connectorPinKey(c.id), null)
      const at = pin ? c.args.indexOf(pin.fixed) : -1
      // Changed by hand since then: the user decides about the version
      if (!pin || !c.command || at < 0) return null
      let hit = asked.get(c.id)
      if (!hit || hit.fixed !== pin.fixed || Date.now() - hit.at > UPDATE_EVERY_MS) {
        const args = c.args.map((a, i) => (i === at ? pin.floating : a))
        const latest = await currentPin(c.command, args, false).catch(() => null)
        hit = { at: Date.now(), fixed: pin.fixed, latest: latest && { fixed: latest.fixed, label: latest.label } }
        asked.set(c.id, hit)
      }
      if (!hit.latest || hit.latest.fixed === pin.fixed) return null
      return { id: c.id, current: pin.label, latest: hit.latest.label, command: commandText(c.command, c.args.map((a, i) => (i === at ? hit.latest!.fixed : a))) }
    })
  )
  return out.filter((u): u is ConnectorUpdate => !!u)
}

export function applyConnectorUpdate(id: string, command: string): ConnectorView {
  const c = getConnector(id)
  const pin = getRepo().getSetting<StoredPin | null>(connectorPinKey(id), null)
  const latest = asked.get(id)?.latest
  if (!pin || !latest || !c.command) throw new Error(t('There is no newer version.'))
  const args = c.args.map((a) => (a === pin.fixed ? latest.fixed : a))
  if (commandText(c.command, args) !== command) throw new Error(t('The command has changed. Please check it again.'))
  const saved = saveConnector({ id, name: c.name, transport: 'stdio', command: c.command, args, env: c.env.map((e) => ({ key: e.key })) })
  getRepo().setSetting(connectorPinKey(id), { ...pin, ...latest } satisfies StoredPin)
  return saved
}

/** Tests only: forget what the registries answered. */
export function resetPasteForTests(): void {
  kept.clear()
  asked.clear()
}
