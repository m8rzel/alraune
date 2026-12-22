// Tailscale parsing (without CLI) and device list in the DB.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/main/db/db'
import { Repo } from '../src/main/db/repo'
import { cliEnv, findTailscaleCli, parseStatus, readStatus, refreshDevices } from '../src/main/handoff/tailscale'

const STATUS = {
  BackendState: 'Running',
  Self: { ID: 'nSelf', HostName: 'MacBook Pro', DNSName: 'macbook-pro.tail.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['100.1.1.1', 'fd7a::1'], UserID: 7 },
  Peer: {
    k1: { ID: 'nMini', HostName: 'Mac mini', DNSName: 'mac-mini.tail.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['100.1.1.2'], UserID: 7 },
    k2: { ID: 'nOld', HostName: 'Alt', DNSName: 'alt.tail.ts.net.', OS: 'linux', Online: false, TailscaleIPs: ['100.1.1.3'], UserID: 7, LastSeen: '2026-01-01T00:00:00Z' },
    k3: { ID: 'nShared', HostName: 'Fremd', DNSName: 'fremd.ts.net.', OS: 'linux', Online: true, TailscaleIPs: ['100.1.1.9'], UserID: 99 }
  },
  User: { '7': { LoginName: 'me@example.com' } }
}

describe('Tailscale', () => {
  it('forces the app bundle\'s CLI mode, even without a terminal environment', () => {
    const env = cliEnv({ PATH: '/usr/bin:/bin', HOME: '/Users/x' })
    expect(env.TAILSCALE_BE_CLI).toBe('1')
    expect(env.PATH).toBe('/usr/bin:/bin')
  })

  it('reads self, peers and login', () => {
    const s = parseStatus(STATUS)
    expect(s.self).toMatchObject({ id: 'nSelf', name: 'MacBook Pro', ipv4: '100.1.1.1', hostname: 'macbook-pro' })
    expect(s.selfLogin).toBe('me@example.com')
    expect(s.peers.map((p) => p.name)).toEqual(['Mac mini', 'Alt', 'Fremd'])
  })

  it('writes own devices into the DB and checks Leitstand only for reachable ones', async () => {
    const repo = new Repo(openDatabase(join(mkdtempSync(join(tmpdir(), 'leitstand-ts-')), 't.db')))
    const probed: string[] = []
    const r = await refreshDevices({
      repo,
      port: 47821,
      selfServerRunning: true,
      readStatusImpl: async () => parseStatus(STATUS),
      probe: async (ip) => {
        probed.push(ip)
        return ip === '100.1.1.2' ? { deviceName: 'Mac mini' } : null
      }
    })
    expect(r.hint).toBeNull()
    expect(probed).toEqual(['100.1.1.2'])
    expect(r.devices.map((d) => [d.name, d.isSelf, d.online, d.leitstandRunning])).toEqual([
      ['MacBook Pro', true, true, true],
      ['Mac mini', false, true, true],
      ['Alt', false, false, false]
    ])
  })

  it('without Tailscale: empty with notice', async () => {
    const repo = new Repo(openDatabase(join(mkdtempSync(join(tmpdir(), 'leitstand-ts-')), 't.db')))
    const r = await refreshDevices({ repo, port: 1, selfServerRunning: false, readStatusImpl: async () => Promise.reject(new Error('Tailscale ist nicht installiert')) })
    expect(r.devices).toEqual([])
    expect(r.hint).toMatch(/Tailscale/)
  })

  // Read-only against the real CLI, only when explicitly requested: LEITSTAND_TAILSCALE_LIVE=1
  it.skipIf(!process.env.LEITSTAND_TAILSCALE_LIVE)('reads the real tailnet (read-only)', async () => {
    expect(findTailscaleCli()).toBeTruthy()
    const s = await readStatus()
    console.log(
      'Tailnet:',
      [s.self, ...s.peers].filter(Boolean).map((n) => `${n!.name} (${n!.os ?? '?'}, ${n!.online ? 'online' : 'offline'})`).join('; ')
    )
    expect(s.self).toBeTruthy()
  })
})
