// Docker-Arbeitsort: Login-Dateien nur read-only, nur auf Wunsch, und das Boot-Skript verlinkt sie für die CLIs.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loginMountArgs, loginMountCandidates } from '../src/main/locations/docker'
import { DOCKER_LOGIN_LINKS, dockerLoginLinks, planRemoteRun } from '../src/main/locations/remote'

describe('Login-Mounts für Docker', () => {
  it('findet nur vorhandene Login-Dateien und hängt sie read-only ein', () => {
    const home = mkdtempSync(join(tmpdir(), 'leitstand-home-'))
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'auth.json'), '{}')
    const m = loginMountCandidates({}, home)
    expect(m.find((x) => x.cli === 'codex')).toMatchObject({ exists: true, containerPath: '/leitstand-logins/codex/auth.json', note: null })
    expect(m.find((x) => x.cli === 'claude')).toMatchObject({ exists: false })
    expect(m.find((x) => x.cli === 'claude')?.note).toMatch(/Schlüsselbund/)
    expect(loginMountArgs(m)).toEqual(['-v', `${join(home, '.codex', 'auth.json')}:/leitstand-logins/codex/auth.json:ro`])
    // CODEX_HOME wird beachtet
    expect(loginMountCandidates({ CODEX_HOME: '/x/codex' }, home).find((x) => x.cli === 'codex')?.hostPath).toBe('/x/codex/auth.json')
  })

  it('Boot-Skript verlinkt die Logins nur bei Docker, nicht bei SSH', () => {
    const d = planRemoteRun({ kind: 'docker', host: 'c1' }, { cmd: '/usr/local/bin/codex', args: ['exec'], cwd: '/p' })
    expect(d.preamble).toContain(DOCKER_LOGIN_LINKS)
    const s = planRemoteRun({ kind: 'ssh', host: 'h1' }, { cmd: 'codex', args: ['exec'], cwd: '/p' })
    expect(s.preamble).not.toContain('/leitstand-logins')
  })

  it('die Verweise funktionieren in einer echten Shell und kopieren nichts', () => {
    const root = mkdtempSync(join(tmpdir(), 'leitstand-loginlinks-'))
    const L = join(root, 'logins')
    mkdirSync(join(L, 'codex'), { recursive: true })
    writeFileSync(join(L, 'codex', 'auth.json'), '{"x":1}')
    const script = `${DOCKER_LOGIN_LINKS.replace('L=/leitstand-logins', `L=${L}`)}\necho "$CODEX_HOME"; echo "\${CLAUDE_CONFIG_DIR:-none}"`
    const out = execFileSync('/bin/sh', ['-c', script], { env: { HOME: root, PATH: '/usr/bin:/bin' } }).toString().trim().split('\n')
    expect(out[0]).toBe(join(root, '.leitstand-logins', 'codex'))
    expect(out[1]).toBe('none')
    expect(readlinkSync(join(root, '.leitstand-logins', 'codex', 'auth.json'))).toBe(join(L, 'codex', 'auth.json'))
    // vom Image gesetztes CODEX_HOME wird ersetzt, dessen config.toml mitverlinkt
    const img = join(root, 'image-codex')
    mkdirSync(img)
    writeFileSync(join(img, 'config.toml'), 'model = "x"')
    const out2 = execFileSync('/bin/sh', ['-c', script], { env: { HOME: root, PATH: '/usr/bin:/bin', CODEX_HOME: img } }).toString().trim().split('\n')
    expect(out2[0]).toBe(join(root, '.leitstand-logins', 'codex'))
    expect(readlinkSync(join(root, '.leitstand-logins', 'codex', 'config.toml'))).toBe(join(img, 'config.toml'))
    // vom Adapter gesetztes CODEX_HOME hat Vorrang: dann keine Zeile dafür
    expect(dockerLoginLinks(['CODEX_HOME'])).not.toContain('codex/auth.json')
    const plan = planRemoteRun({ kind: 'docker', host: 'c' }, { cmd: 'codex', args: [], cwd: '/p', env: { CODEX_HOME: '/eigen' } })
    expect(plan.preamble).not.toContain('CODEX_HOME="$h/codex"')
  })
})
