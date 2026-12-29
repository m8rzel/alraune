// Names under which Alraune passes its MCP servers to Codex. Codex merges `-c mcp_servers.<name>.…` key by key into an
// entry of the same name from its own configuration: command + url aborts the start ("url is not supported for stdio"),
// and with the same transport the user's headers, environment or enabled=false would apply to the connector
// (checked with codex 0.178.0). A connector whose name is taken therefore gets its own key, and the user's entry of that
// name is off for the run – as in the other harnesses, where Alraune's server replaces the one with the same name.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProjectPermissions } from '@shared/api/phase2'
import { parseTomlLite } from '../hub/toml-lite'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { codexConnectorConfig, connectorServerPolicy } from '../permissions/harness-args'
import { mainDir } from './accounts'
import { isCoordinatorRun, type HarnessRunInput } from './types'

type Transport = 'stdio' | 'http' | null

interface ConfiguredServer {
  /** null = unknown or contradictory */
  transport: Transport
  /** From a file Codex always loads. Project files only count if the user trusts the project. */
  certain: boolean
}

export interface CodexServers {
  servers: Map<string, ConfiguredServer>
  /** A file could not be read completely: there may be more names. */
  incomplete: boolean
}

/** Servers of one config.toml in any notation (tables, inline tables, quoted or dotted keys). */
function serversOf(toml: string): { servers: Map<string, Transport>; incomplete: boolean } {
  const servers = new Map<string, Transport>()
  try {
    const defs = parseTomlLite(toml).mcp_servers
    if (defs && typeof defs === 'object')
      for (const [name, def] of Object.entries(defs as Record<string, unknown>)) {
        const d = (def && typeof def === 'object' ? def : {}) as Record<string, unknown>
        servers.set(name, d.command !== undefined ? 'stdio' : d.url !== undefined ? 'http' : null)
      }
    return { servers, incomplete: false }
  } catch {
    // Notation our small reader doesn't know: at least the tables with command or url up to the next header
    for (const m of toml.matchAll(/^[ \t]*\[\s*mcp_servers\s*\.\s*(?:"([^"\n]+)"|'([^'\n]+)'|([A-Za-z0-9_-]+))\s*\](.*(?:\n(?![ \t]*\[).*)*)/gm)) {
      const key = /^[ \t]*(command|url)[ \t]*=/m.exec(m[4])?.[1]
      servers.set(m[1] ?? m[2] ?? m[3], key === 'command' ? 'stdio' : key === 'url' ? 'http' : null)
    }
    return { servers, incomplete: true }
  }
}

/** Project configurations from the work folder up to the repository (Codex loads each `.codex/config.toml` on the way). */
function projectConfigFiles(cwd: string): string[] {
  const out: string[] = []
  for (let dir = cwd; ; dir = dirname(dir)) {
    out.push(join(dir, '.codex', 'config.toml'))
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return out
  }
}

/** MCP servers from the user's Codex configuration (read only): system, CODEX_HOME and project. */
export function codexConfiguredServers(codexHome: string, cwd?: string): CodexServers {
  const out: CodexServers = { servers: new Map(), incomplete: false }
  const seen = new Set<string>()
  const add = (file: string, certain: boolean) => {
    if (seen.has(file)) return
    seen.add(file)
    let toml: string
    try {
      toml = readFileSync(file, 'utf8')
    } catch (err) {
      // Missing is normal; anything else (e.g. no permission) means we don't know the names
      if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) out.incomplete = true
      return
    }
    const found = serversOf(toml)
    if (found.incomplete) out.incomplete = true
    for (const [name, transport] of found.servers) {
      const prev = out.servers.get(name)
      if (!prev) out.servers.set(name, { transport, certain })
      else if (prev.transport !== transport) prev.transport = null
    }
  }
  if (process.platform !== 'win32') add('/etc/codex/config.toml', true)
  add(join(codexHome, 'config.toml'), true)
  if (cwd) for (const f of projectConfigFiles(cwd)) add(f, false)
  return out
}

/**
 * Switches the user's servers off for this run. Codex rejects enabled=false for an entry it doesn't know ("invalid
 * transport"); servers from project files therefore get a matching placeholder that is never started.
 * Must come before all other `-c mcp_servers.…`: the table form replaces earlier ones.
 */
function offArgs(servers: Iterable<[string, ConfiguredServer]>): string[] {
  const args: string[] = []
  const quoted: string[] = []
  for (const [name, s] of servers) {
    if (!s.certain && !s.transport) continue
    const keys = ['enabled=false']
    if (!s.certain) keys.push(s.transport === 'stdio' ? 'command="true"' : 'url="http://127.0.0.1"')
    if (/^[A-Za-z0-9_-]+$/.test(name)) for (const k of keys) args.push('-c', `mcp_servers.${name}.${k}`)
    // Codex splits the key of -c at every dot, even inside quotes: such names only work as a table
    else quoted.push(`${JSON.stringify(name)}={${keys.join(',')}}`)
  }
  return quoted.length ? ['-c', `mcp_servers={${quoted.join(',')}}`, ...args] : args
}

/**
 * Disables all of the user's MCP servers for the coordinator: those from the configuration via enabled=false, those from
 * plugins and apps via the feature switches (checked with `codex mcp list`; plugin servers can't be disabled individually).
 */
export function codexUserMcpOffArgs(codexHome = mainDir('codex'), cwd?: string): string[] {
  return ['-c', 'features.plugins=false', '-c', 'features.apps=false', ...offArgs(codexConfiguredServers(codexHome, cwd).servers)]
}

export interface CodexMcpNames {
  /** Alraune's name → key in Codex, only where they differ. */
  keys: Map<string, string>
  /** Arguments that switch off the user's servers of the same name (coordinator: all of them). */
  off: string[]
}

export const NO_CODEX_RENAMES: CodexMcpNames = { keys: new Map(), off: [] }

function freeKey(base: string, taken: Set<string>): string {
  let key = base
  for (let i = 2; taken.has(key); i++) key = `${base}-${i}`
  taken.add(key)
  return key
}

/** Decides the names for a run. Permissions, cards and history keep using Alraune's names (see CodexJsonParser). */
export function codexMcpNames(input: HarnessRunInput, perms?: ProjectPermissions | null): CodexMcpNames {
  const coordinator = isCoordinatorRun(input)
  // Denied connectors aren't passed on (codexExtraMcp), so they don't replace anything either
  const connectors = (input.extraMcp ?? []).map((c) => c.name).filter((n) => n !== MCP_SERVER_NAME && codexConnectorConfig(connectorServerPolicy(perms, n)))
  const keys = new Map<string, string>()
  // Docker/SSH: the configuration there is unknown at the start → always our own keys
  if (input.location.kind !== 'local') {
    const taken = new Set(connectors)
    for (const n of connectors) keys.set(n, freeKey(`${n}-leitstand`, taken))
    return { keys, off: [] }
  }
  const home = input.account?.dir ?? mainDir('codex')
  const own = codexConfiguredServers(home, input.location.cwd)
  const taken = new Set([...own.servers.keys(), ...connectors, MCP_SERVER_NAME])
  for (const n of connectors) if (own.incomplete || own.servers.has(n)) keys.set(n, freeKey(`${n}-leitstand`, taken))
  if (input.mcp?.url && own.servers.has(MCP_SERVER_NAME)) keys.set(MCP_SERVER_NAME, freeKey('alraune', taken))
  // Coordinator: the read-only sandbox doesn't apply to MCP calls → none of the user's servers
  return { keys, off: coordinator ? codexUserMcpOffArgs(home, input.location.cwd) : offArgs([...own.servers].filter(([n]) => keys.has(n))) }
}

/** System context: instructions, skills and the account list use Alraune's names – say what they are called in this run. */
export function codexMcpNamesNote(names: CodexMcpNames): string {
  if (!names.keys.size) return ''
  return `# MCP server names in this run
Some MCP servers have a different technical name in this run. Wherever instructions, skills or the user mention the name on the left, use the tools of the server on the right:
${[...names.keys].map(([name, key]) => `- "${name}" (mcp__${name}__…): server "${key}" (mcp__${key}__…)`).join('\n')}`
}
