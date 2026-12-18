// Server-Passwort von `opencode serve`: wird nicht an Shell-Befehle vererbt – ist aber per `ps -E` lesbar (keine Grenze,
// steht unter „nicht durchgesetzt“). Der Live-Test belegt beides, damit eine Änderung bei OpenCode auffällt.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OPENCODE_ENV_SCRUB_PLUGIN, OpenCodeSecretFiles, opencodeConfig } from '../src/main/harness/opencode'
import type { HarnessRunInput } from '../src/main/harness/types'

const input = { prompt: 'x', location: { kind: 'local', cwd: '/tmp' } } as unknown as HarnessRunInput

const opencodeBin = (() => {
  const r = spawnSync('/bin/sh', ['-c', 'command -v opencode'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
})()

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => res(p))
    })
  })

describe('OpenCode: Server-Passwort wird nicht vererbt (keine Grenze: per ps lesbar)', () => {
  it('Plugin steht in der Konfiguration, liegt als 0600-Datei vor und löscht die Variable', async () => {
    const s = new OpenCodeSecretFiles()
    const file = s.writeFile('leitstand-env-scrub.js', OPENCODE_ENV_SCRUB_PLUGIN)
    const url = pathToFileURL(file).href
    const cfg = opencodeConfig(input, { plugins: [url] }) as Record<string, any>
    expect(cfg.plugin).toEqual([url])
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, 'utf8')).toBe(OPENCODE_ENV_SCRUB_PLUGIN)

    const before = process.env.OPENCODE_SERVER_PASSWORD
    process.env.OPENCODE_SERVER_PASSWORD = 'test-geheim'
    try {
      const mod = await import(/* @vite-ignore */ url)
      expect(await mod.LeitstandEnvScrub({})).toEqual({})
      expect(process.env.OPENCODE_SERVER_PASSWORD).toBeUndefined()
    } finally {
      if (before === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
      else process.env.OPENCODE_SERVER_PASSWORD = before
    }
    s.cleanup()
    expect(() => statSync(file)).toThrow()
    // ohne Plugins kein plugin-Schlüssel
    expect('plugin' in opencodeConfig(input)).toBe(false)
  })

  // Startet die echte opencode-CLI (eigene Sitzung, Nutzer-Konfiguration): nur mit ausdrücklicher Freischaltung
  it.skipIf(!opencodeBin || process.env.LEITSTAND_ALLOW_REAL_HARNESS !== '1')(
    'live: Shell-Befehl erbt das Passwort nicht, liest es aber per ps -E aus dem Server-Prozess; Basic-Auth bleibt aktiv',
    async () => {
      const s = new OpenCodeSecretFiles()
      const cwd = mkdtempSync(join(tmpdir(), 'leitstand-oc-test-'))
      const port = await freePort()
      const base = `http://127.0.0.1:${port}`
      const password = 'pw-' + Math.random().toString(36).slice(2)
      const auth = 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64')
      const plugin = pathToFileURL(s.writeFile('leitstand-env-scrub.js', OPENCODE_ENV_SCRUB_PLUGIN)).href
      const child = spawn(opencodeBin!, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], {
        cwd,
        env: { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig(input, { plugins: [plugin] }, s.ref)), OPENCODE_SERVER_PASSWORD: password },
        stdio: 'ignore'
      })
      const call = (path: string, body?: unknown, authz: string | null = auth) =>
        fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { 'content-type': 'application/json', ...(authz ? { authorization: authz } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body)
        })
      try {
        let up = false
        for (let i = 0; i < 80 && !up; i++) {
          up = await call('/config').then((r) => r.ok, () => false)
          if (!up) await new Promise((r) => setTimeout(r, 250))
        }
        expect(up).toBe(true)
        const session = (await (await call('/session', { title: 'env-test' })).json()) as { id: string }
        // Shell-Befehl ohne Modellaufruf
        const res = await call(`/session/${session.id}/shell`, { agent: 'build', command: 'echo "PW=<${OPENCODE_SERVER_PASSWORD:-leer}>"' })
        expect(res.ok).toBe(true)
        const text = JSON.stringify(await res.json())
        expect(text).toContain('PW=<leer>')
        expect(text).not.toContain(password)
        // Bekannte Grenze: Start-Umgebung des Servers (Elternprozess der Shell) ist für denselben Nutzer lesbar
        const ps = await call(`/session/${session.id}/shell`, { agent: 'build', command: 'ps -E -ww -o command= -p $PPID' })
        const psText = JSON.stringify(await ps.json())
        expect(psText).toContain('opencode')
        expect(psText).toContain(`OPENCODE_SERVER_PASSWORD=${password}`)
        // Auth wirkt weiter
        expect((await call('/config', undefined, null)).status).toBe(401)
        expect((await call('/config', undefined, 'Basic ' + Buffer.from('opencode:falsch').toString('base64'))).status).toBe(401)
        expect((await call('/config')).status).toBe(200)
        // Test-Sitzung bei OpenCode wieder entfernen
        await fetch(`${base}/session/${session.id}`, { method: 'DELETE', headers: { authorization: auth } }).catch(() => {})
      } finally {
        child.kill('SIGTERM')
        s.cleanup()
        rmSync(cwd, { recursive: true, force: true })
      }
    },
    40_000
  )
})
