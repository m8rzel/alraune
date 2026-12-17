// „Mach auf dem Mac mini weiter“: Werkzeugpfad des Koordinators (handoff_start) ohne Modelllauf –
// Gerätesuche per Teilname und echter Gerätewechsel über den Peer-Server auf 127.0.0.1.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Device } from '@shared/types'
import { getRepo, initContext } from '../src/main/context'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { resolveDevice } from '../src/main/handoff/devices'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { makeDevice, tempRoot } from './handoff-fixture'

const dev = (p: Partial<Device> & Pick<Device, 'id' | 'name'>): Device => ({ hostname: p.name.toLowerCase().replace(/\W+/g, '-'), tailscaleIp: null, os: 'macOS', isSelf: false, online: true, leitstandRunning: true, lastSeen: null, ...p })
const LIST = [
  dev({ id: 'self', name: 'MacBook Pro von Test', isSelf: true }),
  dev({ id: 'mini', name: 'Mac mini von Test' }),
  dev({ id: 'old', name: 'MacBook Pro von Test', online: false, leitstandRunning: false }),
  dev({ id: 'mb2', name: 'Test’s MacBook Pro', online: false, leitstandRunning: false })
]

describe('resolveDevice', () => {
  it('findet per Teilname, Hostname oder ID', () => {
    expect(resolveDevice(LIST, 'Mac mini')).toEqual({ device: LIST[1] })
    expect(resolveDevice(LIST, 'mac-mini-von-test')).toEqual({ device: LIST[1] })
    expect(resolveDevice(LIST, 'mini')).toEqual({ device: LIST[1] })
    expect(resolveDevice(LIST, 'mini')).toEqual(resolveDevice(LIST, 'MINI'))
  })
  it('eigenes Gerät, Unbekanntes und Mehrdeutiges: Fehler mit Geräteliste', () => {
    expect(resolveDevice(LIST, 'MacBook Pro von Test')).toEqual({ error: 'Das ist dieses Gerät.' })
    const none = resolveDevice(LIST, 'iMac')
    expect('error' in none && none.error).toMatch(/nicht gefunden\. Bekannte Geräte: „Mac mini von Test“ \(Leitstand läuft\)/)
    const amb = resolveDevice(LIST, 'macbook')
    expect('error' in amb && amb.error).toMatch(/nicht eindeutig/)
  })
})

describe('Koordinator-Werkzeug handoff_start', () => {
  const servers: PeerServer[] = []
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close()
    delete process.env.LEITSTAND_PEER_PORT
  })

  it('„Mac mini“ → Gerätewechsel läuft durch, Projekt hier gesperrt', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-kochat-')), deviceName: 'MacBook' })
    const projectPath = mkdtempSync(join(tmpdir(), 'leitstand-kochat-proj-'))
    mkdirSync(join(projectPath, 'src'))
    writeFileSync(join(projectPath, 'src', 'a.ts'), 'export const a = 1\n')
    const projectId = getRepo().createProject({ name: 'Demo', path: projectPath }).id
    const B = makeDevice(tempRoot(), 'Mac-mini')
    const s = await startPeerServer({
      host: '127.0.0.1',
      port: 0,
      repo: B.repo,
      dataDir: B.dataDir,
      home: B.home,
      deviceName: B.name,
      verifier: async () => ({ loginName: 't@example.com', nodeId: 'self', nodeName: 'macbook' })
    })
    servers.push(s)
    process.env.LEITSTAND_PEER_PORT = String(s.port)
    for (const d of LIST) getRepo().upsertDevice({ ...d, tailscaleIp: d.id === 'mini' ? '127.0.0.1' : null })

    const def = coordinatorToolDefs(projectId, () => undefined).find((t) => t.name === 'handoff_start')!
    const res = (await def.handler({ device: 'Mac mini' } as never, {})) as { content: { text: string }[]; isError?: boolean }
    expect(res.isError).toBeFalsy()
    expect(res.content[0].text).toMatch(/Mac mini von Test abgeschlossen/)
    expect(getRepo().getProject(projectId)!.lockedByDevice).toBe('Mac mini von Test')
    expect(B.repo.getProject(projectId)).not.toBeNull()

    const bad = (await def.handler({ device: 'iMac' } as never, {})) as { content: { text: string }[]; isError?: boolean }
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toMatch(/Bekannte Geräte/)
  })
})
