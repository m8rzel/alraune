// Ergebnis-Dateien über echtes SSH gegen einen Wegwerf-sshd im Docker (eigener Test-Schlüssel, eigene Konfiguration,
// nie die Schlüssel oder ~/.ssh des Nutzers). Läuft nur mit
//   LEITSTAND_LIVE_SSH_RIG=<ordner mit ssh-Hülle>   (Hülle ruft /usr/bin/ssh -F <ordner>/config auf; Host alraune-test)
// Aufbau: sh scripts/ssh-test-rig.sh <ordner>; danach docker rm -f alraune-ssh-test
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setBinaryOverride } from '../src/main/harness/util'
import { runRemoteScript, shq } from '../src/main/locations/remote'
import { fetchRemoteFile, parseRemoteUrl, remoteCollect, remoteMark } from '../src/main/threads/remote-result-files'

const RIG = process.env.LEITSTAND_LIVE_SSH_RIG
const t = { kind: 'ssh' as const, host: 'alraune-test' }
const project = '/home/tester/projekt'

describe.skipIf(!RIG)('SSH live (Wegwerf-sshd)', () => {
  beforeAll(async () => {
    setBinaryOverride('ssh', join(RIG!, 'ssh'))
    expect((await runRemoteScript(t, `rm -rf ${shq(project)} && mkdir -p ${shq(project)}`))?.code).toBe(0)
  })
  afterAll(() => setBinaryOverride('ssh', null))

  it('Markierung, Sammeln, Holen mit Fortschritt, falsche Größe und Link abgelehnt', async () => {
    await runRemoteScript(t, `cd ${shq(project)} && printf alt > vorher.png`)
    await new Promise((r) => setTimeout(r, 1100))
    expect(await remoteMark(t, 'thr_ssh1')).toBe(true)
    await new Promise((r) => setTimeout(r, 1100))
    const make = `cd ${shq(project)} && mkdir -p renders node_modules/x && printf PNGDATA > renders/a.png && head -c 3000000 /dev/urandom > renders/gross.bin && printf x > node_modules/x/n.png && ln -s /etc/passwd renders/link.png`
    expect((await runRemoteScript(t, make))?.code).toBe(0)
    const files = await remoteCollect(t, project, 'thr_ssh1', ['/etc/hosts'], new Set())
    const names = files.map((f) => f.path.slice(f.path.indexOf(project) + project.length + 1)).sort()
    expect(names).toEqual(['renders/a.png', 'renders/gross.bin'])
    expect(files[0].path.startsWith('ssh://alraune-test/')).toBe(true)
    const big = files.find((f) => f.path.endsWith('gross.bin'))!
    const dir = mkdtempSync(join(tmpdir(), 'ls-ssh-'))
    const seen: number[] = []
    const dest = join(dir, 'gross.bin')
    expect(await fetchRemoteFile(t, parseRemoteUrl(big.path)!.path, dest, big.size, (n) => seen.push(n))).toBe(dest)
    expect(statSync(dest).size).toBe(3000000)
    expect(seen.length).toBeGreaterThan(1)
    expect(seen[seen.length - 1]).toBe(3000000)
    const small = files.find((f) => f.path.endsWith('a.png'))!
    expect(await fetchRemoteFile(t, parseRemoteUrl(small.path)!.path, join(dir, 'a.png'), 7)).toBe(join(dir, 'a.png'))
    expect(readFileSync(join(dir, 'a.png'), 'utf8')).toBe('PNGDATA')
    expect(await fetchRemoteFile(t, parseRemoteUrl(small.path)!.path, join(dir, 'falsch.png'), 99)).toBeNull()
    expect(existsSync(join(dir, 'falsch.png'))).toBe(false)
    expect(await fetchRemoteFile(t, `${project}/renders/link.png`, join(dir, 'link.png'), 0)).toBeNull()
  })
})
