// Tailscale binding: find the CLI, read devices, verify peers via whois, ping Leitstand there.
// Only reads – never changes Tailscale settings.
import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { request } from 'node:http'
import { delimiter, join } from 'node:path'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import type { Device } from '@shared/types'
import type { PeerIdentity, PeerVerifier } from './types'
import { t } from '@shared/i18n'

const APP_BUNDLE_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

/** Looks for the Tailscale CLI: LEITSTAND_TAILSCALE_CLI, then PATH, then the app bundle. */
export function findTailscaleCli(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates: string[] = []
  if (env.LEITSTAND_TAILSCALE_CLI) candidates.push(env.LEITSTAND_TAILSCALE_CLI)
  for (const dir of (env.PATH ?? '').split(delimiter)) if (dir) candidates.push(join(dir, 'tailscale'))
  candidates.push('/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', APP_BUNDLE_CLI)
  for (const c of candidates) {
    try {
      accessSync(c, constants.X_OK)
      return c
    } catch {
      /* weiter */
    }
  }
  return null
}

/**
 * Environment for the CLI. The Tailscale app (App Store/standalone) only has its bundle binary; without a
 * terminal (no TERM, as with an app opened via Finder/login) it starts as a GUI and fails with "CLIError 3".
 * TAILSCALE_BE_CLI=1 forces CLI mode – otherwise the installed app never sees the tailnet.
 */
export function cliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, TAILSCALE_BE_CLI: '1' }
}

function run(cli: string, args: string[], timeoutMs = 8000): Promise<string> {
  return new Promise((res, rej) => {
    execFile(cli, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: cliEnv() }, (err, stdout, stderr) => {
      if (err) rej(new Error(`tailscale ${args[0]}: ${String(stderr || err.message).trim()}`))
      else res(stdout)
    })
  })
}

export interface TailnetNode {
  id: string
  name: string
  hostname: string
  dnsName: string | null
  os: string | null
  online: boolean
  ipv4: string | null
  userId: string | null
  lastSeen: string | null
}

export interface TailnetStatus {
  backendState: string
  self: TailnetNode | null
  selfLogin: string | null
  peers: TailnetNode[]
}

type RawNode = {
  ID?: string
  HostName?: string
  DNSName?: string
  OS?: string
  Online?: boolean
  TailscaleIPs?: string[]
  UserID?: number | string
  LastSeen?: string
}

function mapNode(n: RawNode): TailnetNode {
  const dns = n.DNSName ? n.DNSName.replace(/\.$/, '') : null
  const lastSeen = n.LastSeen && !n.LastSeen.startsWith('0001-') ? n.LastSeen : null
  return {
    id: String(n.ID ?? ''),
    name: n.HostName || dns?.split('.')[0] || t('Unknown'),
    hostname: dns?.split('.')[0] || n.HostName || '',
    dnsName: dns,
    os: n.OS || null,
    online: !!n.Online,
    ipv4: (n.TailscaleIPs ?? []).find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? null,
    userId: n.UserID != null ? String(n.UserID) : null,
    lastSeen
  }
}

/** Pure evaluation of `tailscale status --json` (testable without the CLI). */
export function parseStatus(json: unknown): TailnetStatus {
  const j = (json ?? {}) as { BackendState?: string; Self?: RawNode; Peer?: Record<string, RawNode>; User?: Record<string, { LoginName?: string }> }
  const self = j.Self ? mapNode(j.Self) : null
  if (self) self.online = j.BackendState === 'Running'
  const selfLogin = self?.userId && j.User?.[self.userId]?.LoginName ? String(j.User[self.userId].LoginName) : null
  const peers = Object.values(j.Peer ?? {}).map(mapNode).filter((p) => p.id)
  return { backendState: j.BackendState ?? 'Unknown', self, selfLogin, peers }
}

export async function readStatus(cli = findTailscaleCli()): Promise<TailnetStatus> {
  if (!cli) throw new Error(t('Tailscale isn’t installed'))
  return parseStatus(JSON.parse(await run(cli, ['status', '--json'])))
}

/** `tailscale whois --json <ip>` → login and device. */
export async function whois(ip: string, cli = findTailscaleCli()): Promise<PeerIdentity | null> {
  if (!cli) return null
  if (!/^[0-9a-fA-F.:]+$/.test(ip)) return null
  try {
    const j = JSON.parse(await run(cli, ['whois', '--json', ip], 5000)) as {
      UserProfile?: { LoginName?: string }
      Node?: { StableID?: string; ID?: number; ComputedName?: string; Name?: string }
    }
    if (!j.UserProfile?.LoginName) return null
    return {
      loginName: j.UserProfile.LoginName,
      nodeId: j.Node?.StableID ?? (j.Node?.ID != null ? String(j.Node.ID) : null),
      nodeName: j.Node?.ComputedName ?? j.Node?.Name ?? null
    }
  } catch {
    return null
  }
}

/**
 * Default verifier for the peer server: the peer must belong to the same login in the tailnet
 * as this device. Results are cached for 60 s.
 */
export function tailscaleVerifier(selfLogin: string, cli = findTailscaleCli()): PeerVerifier {
  const cache = new Map<string, { at: number; id: PeerIdentity | null }>()
  return async (remoteIp) => {
    const ip = remoteIp.replace(/^::ffff:/, '')
    const hit = cache.get(ip)
    if (hit && Date.now() - hit.at < 60_000) return hit.id
    const who = await whois(ip, cli)
    const id = who && who.loginName === selfLogin ? who : null
    cache.set(ip, { at: Date.now(), id })
    return id
  }
}

/** Is a Leitstand answering there? GET /leitstand/hello with a short timeout. */
export function probeLeitstand(host: string, port: number, timeoutMs = 1500): Promise<{ deviceName: string; key?: string } | null> {
  return new Promise((res) => {
    const req = request({ host, port, path: '/leitstand/hello', method: 'GET', timeout: timeoutMs, headers: { 'x-leitstand': '1' } }, (r) => {
      let body = ''
      r.setEncoding('utf8')
      r.on('data', (c) => (body += c))
      r.on('end', () => {
        try {
          const j = JSON.parse(body) as { app?: string; deviceName?: string; key?: unknown }
          res(r.statusCode === 200 && j.app === 'leitstand' ? { deviceName: String(j.deviceName ?? ''), ...(typeof j.key === 'string' ? { key: j.key } : {}) } : null)
        } catch {
          res(null)
        }
      })
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => res(null))
    req.end()
  })
}

export interface RefreshResult {
  devices: Device[]
  /** Notice for the UI when Tailscale is missing or not connected. */
  hint: string | null
  status: TailnetStatus | null
  /** Public keys of the own devices that answered (pairing.ts) */
  keys?: Record<string, string>
}

/** Reads the tailnet, writes self + peers into the devices table and checks where Leitstand runs. */
export async function refreshDevices(opts: {
  repo: Repo
  port: number
  selfServerRunning: boolean
  readStatusImpl?: () => Promise<TailnetStatus>
  probe?: typeof probeLeitstand
}): Promise<RefreshResult> {
  let status: TailnetStatus
  try {
    status = await (opts.readStatusImpl ?? (() => readStatus()))()
  } catch (err) {
    return { devices: [], hint: t('Tailscale unavailable: {error}. Device handoff needs Tailscale on both devices.', { error: (err as Error).message }), status: null }
  }
  if (status.backendState !== 'Running' || !status.self) {
    return { devices: [], hint: t('Tailscale isn’t connected (state: {state}).', { state: status.backendState }), status }
  }
  const probe = opts.probe ?? probeLeitstand
  const now = nowIso()
  const self = status.self
  // Only own devices (same user); other people's shared devices are left out.
  const peers = status.peers.filter((p) => !self.userId || p.userId === self.userId)
  const running = await Promise.all(peers.map((p) => (p.online && p.ipv4 ? probe(p.ipv4, opts.port) : Promise.resolve(null))))
  opts.repo.upsertDevice({
    id: self.id,
    name: self.name,
    hostname: self.hostname,
    tailscaleIp: self.ipv4,
    os: self.os,
    isSelf: true,
    online: true,
    leitstandRunning: opts.selfServerRunning,
    lastSeen: now
  })
  peers.forEach((p, i) =>
    opts.repo.upsertDevice({
      id: p.id,
      name: p.name,
      hostname: p.hostname,
      tailscaleIp: p.ipv4,
      os: p.os,
      isSelf: false,
      online: p.online,
      leitstandRunning: !!running[i],
      lastSeen: p.online ? now : p.lastSeen
    })
  )
  // Reset entries previously remembered as "self" (e.g. after signing in again)
  opts.repo.db.prepare('UPDATE devices SET is_self = 0 WHERE is_self = 1 AND id <> ?').run(self.id)
  return { devices: opts.repo.listDevices(), hint: null, status, keys: Object.fromEntries(peers.flatMap((p, i) => (running[i]?.key ? [[p.id, running[i]!.key!]] : []))) }
}
