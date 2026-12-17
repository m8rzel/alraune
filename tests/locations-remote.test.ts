// Arbeitsorte ohne echte Ziele: Quoting, Ortsauflösung, Boot-Präambel (lokal per sh ausgeführt), Parser.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isLocationSupported, UnsupportedLocationError, workLocationFor } from '../src/main/harness/types'
import { mountsCover, parseContainers } from '../src/main/locations/docker'
import { parseProbe, planRemoteRun, remoteWorktreeScript, shq, terminalCommand } from '../src/main/locations/remote'
import { remoteHarnessScript } from '../src/main/locations/remote-harness'
import { parseSshConfigHosts } from '../src/main/locations/service'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH ?? '/private/tmp/claude-501/s/379929353252/scratchpad'
let oldTmp: string | undefined
let tmp: string
beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true })
  tmp = mkdtempSync(join(SCRATCH, 'loc-unit-'))
  oldTmp = process.env.TMPDIR
  process.env.TMPDIR = tmp // os.tmpdir() → Scratch, damit Temp-Dateien im Scratch landen
})
afterAll(() => {
  process.env.TMPDIR = oldTmp
})

/** Führt das Startskript eines Plans lokal mit sh aus (wie docker exec … sh -c, nur ohne Container). */
function runPlanLocally(starter: string, input: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const c = spawn('/bin/sh', ['-c', starter], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    c.stdout.on('data', (d) => (out += d))
    c.stderr.on('data', (d) => (err += d))
    c.on('close', (code) => resolve({ code, out, err }))
    // Das Skript liest nur so viel stdin, wie es braucht, und endet dann – ein später Schreibversuch ergibt EPIPE (kein Fehler)
    c.stdin.on('error', () => {})
    c.stdin.end(input)
  })
}

describe('Arbeitsort auflösen', () => {
  it('versteht local, docker:<c>, ssh:<host> und lehnt cloud ab', () => {
    expect(workLocationFor('local', '/p')).toEqual({ kind: 'local', cwd: '/p' })
    expect(workLocationFor('docker:leitstand-x', '/p')).toEqual({ kind: 'docker', cwd: '/p', host: 'leitstand-x' })
    expect(workLocationFor('ssh:mini', '/r')).toEqual({ kind: 'ssh', cwd: '/r', host: 'mini' })
    const c = workLocationFor('cloud:env1', '/c')
    expect(isLocationSupported(c)).toBe(false)
    expect(new UnsupportedLocationError(c).message).toMatch(/cloud/)
  })
  it('lehnt Hosts ab, die als Option gelesen würden', () => {
    expect(() => workLocationFor('ssh:-oProxyCommand=x', '/p')).toThrow(/Ungültig/)
    expect(() => workLocationFor('docker:a b', '/p')).toThrow(/Ungültig/)
    expect(() => workLocationFor('ftp:x', '/p')).toThrow(/Unbekannt/)
  })
})

describe('Quoting', () => {
  it('übersteht Leerzeichen, Anführungszeichen und $', async () => {
    const nasty = `a b 'c' "d" $HOME \`x\` ; rm -rf /`
    const r = await runPlanLocally(`printf '%s' ${shq(nasty)}`, '')
    expect(r.out).toBe(nasty)
    expect(shq('')).toBe("''")
  })
})

describe('Boot-Präambel', () => {
  it('reicht Argumente, Umgebung, Temp-Dateien und stdin durch und schreibt die PID', async () => {
    const cfgDir = mkdtempSync(join(tmp, 'leitstand-mcp-'))
    const cfg = join(cfgDir, 'mcp.json')
    writeFileSync(cfg, JSON.stringify({ url: 'http://127.0.0.1:4711/mcp', token: "geh'eim" }))
    const work = mkdtempSync(join(tmp, 'work '))
    const runBase = mkdtempSync(join(tmp, 'runs-'))
    // "CLI" = sh: liest Datei aus dem Argument, Umgebung und stdin
    const plan = planRemoteRun(
      { kind: 'docker', host: 'egal' },
      {
        cmd: '/bin/sh',
        args: ['-c', 'printf "pwd=%s\\n" "$(pwd)"; printf "cfg=%s\\n" "$(cat "$1")"; printf "env=%s\\n" "$TOKEN_X"; printf "in=%s\\n" "$(cat)"', 'x', cfg],
        cwd: work,
        env: { TOKEN_X: 'tok $sp ace', BAD$: 'x' } as Record<string, string>,
        runBase
      }
    )
    expect(plan.args.slice(0, 3)).toEqual(['exec', '-i', 'egal'])
    expect(plan.preamble).not.toContain(cfg) // Pfad wird durch Datei am Ziel ersetzt
    const starter = plan.args[plan.args.length - 1]
    const r = await runPlanLocally(starter, plan.preamble + 'Auftrag mit -- und "Zeichen"')
    expect(r.err).toBe('')
    expect(r.out).toContain(`pwd=${work}`)
    expect(r.out).toContain('cfg={"url":"http://host.docker.internal:4711/mcp","token":"geh\'eim"}') // Docker: Host-Adresse umgeschrieben
    expect(r.out).toContain('env=tok $sp ace')
    expect(r.out).toContain('in=Auftrag mit -- und "Zeichen"')
  })

  it('meldet fehlenden Ordner und fehlende CLI', async () => {
    const a = planRemoteRun({ kind: 'docker', host: 'x' }, { cmd: 'sh', args: [], cwd: '/gibt/es/nicht', runBase: tmp })
    const r1 = await runPlanLocally(a.args[a.args.length - 1], a.preamble)
    expect(r1.code).toBe(98)
    expect(r1.err).toMatch(/Arbeitsordner/)
    const b = planRemoteRun({ kind: 'docker', host: 'x' }, { cmd: '/usr/local/bin/gibtsnicht-cli', args: [], cwd: tmp, runBase: tmp })
    const r2 = await runPlanLocally(b.args[b.args.length - 1], b.preamble)
    expect(r2.code).toBe(127)
    expect(r2.err).toMatch(/gibtsnicht-cli ist am Ziel nicht installiert/)
  })

  it('ssh: Rückwärts-Tunnel für den MCP-Port, Befehl als ein Argument', () => {
    const p = planRemoteRun({ kind: 'ssh', host: 'mini' }, { cmd: 'claude', args: ['--x', 'http://127.0.0.1:5123/mcp?a=1'], cwd: '/Users/x/p' })
    expect(p.args).toContain('-R')
    expect(p.args).toContain('5123:127.0.0.1:5123')
    expect(p.args).toContain('-T')
    expect(p.args.indexOf('mini')).toBe(p.args.length - 2)
    expect(p.args[p.args.length - 1]).toMatch(/^exec \/bin\/sh -c '/)
    expect(p.preamble).toContain("'http://127.0.0.1:5123/mcp?a=1'")
  })
})

describe('Parser', () => {
  it('ssh_config: Hosts ohne Muster', () => {
    expect(parseSshConfigHosts('Host dev d2\n  HostName 1.2.3.4\nHost *\nhost mini # Kommentar\nHost !x a?b\nMatch all\n')).toEqual(['dev', 'd2', 'mini'])
  })
  it('Probe-Ausgabe', () => {
    const r = parseProbe('os=Darwin arm64\ncli:claude=/u/claude\ncli:git=/usr/bin/git\ndir=yes\nwritable=yes\n')
    expect(r).toEqual({ os: 'Darwin arm64', clis: [{ id: 'claude', path: '/u/claude' }], git: true, folder: 'exists', writable: true })
  })
  it('Container-Liste und Mounts', () => {
    const c = parseContainers('leitstand-a\tnode:22\trunning\tUp 2 min\tleitstand.project=prj_1,foo=bar\nx\talpine\texited\tExited (0)\t\n')
    expect(c[0]).toMatchObject({ name: 'leitstand-a', running: true, leitstandProject: 'prj_1' })
    expect(c[1]).toMatchObject({ running: false, leitstandProject: null })
    const m = [{ source: '/Users/a/p', destination: '/Users/a/p' }, { source: '/x', destination: '/y' }]
    expect(mountsCover(m, '/Users/a/p/sub')).toBe(true)
    expect(mountsCover(m, '/Users/a/pp')).toBe(false)
    expect(mountsCover(m, '/x/z')).toBe(false)
  })
  it('Terminal-Befehle', () => {
    expect(terminalCommand({ kind: 'local', cwd: '/p' })).toBeNull()
    expect(terminalCommand({ kind: 'ssh', cwd: '/p q', host: 'mini' })?.args).toContain('-t')
    expect(terminalCommand({ kind: 'docker', cwd: '/p', host: 'c' })?.args.slice(0, 2)).toEqual(['exec', '-it'])
  })
  it('Worktree-Skript ist gültiges sh', async () => {
    const r = await runPlanLocally(`sh -n -c ${shq(remoteWorktreeScript("/a b/'p'", 'thr_1', 'leitstand/x-1'))}`, '')
    expect(r.code).toBe(0)
  })
  it('Worktree-Skript trägt .leitstand/ einmal in info/exclude ein und legt den Worktree an', async () => {
    const repo = join(tmp, 'wt repo')
    mkdirSync(repo)
    const git = (cmd: string) => runPlanLocally(`cd ${shq(repo)} && ${cmd}`, '')
    await git('git init -q && echo a > a && git add a && git -c user.name=T -c user.email=t@t.invalid commit -qm i')
    const script = remoteWorktreeScript(repo, 'thr_x', 'leitstand/x')
    const r1 = await runPlanLocally(`sh -c ${shq(script)}`, '')
    expect(r1.out).toContain('R=created')
    await runPlanLocally(`sh -c ${shq(script)}`, '')
    const ex = await git('cat .git/info/exclude')
    expect(ex.out.split('\n').filter((l) => l === '.leitstand/')).toHaveLength(1)
  })
  it('Harness-Probe: Grok mit leerer auth.json ({}) gilt nicht als angemeldet', async () => {
    const home = join(tmp, 'grokhome')
    const bin = join(tmp, 'grokbin')
    mkdirSync(home, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'grok'), '#!/bin/sh\necho "grok 1.0.0"\n', { mode: 0o755 })
    const probe = () => runPlanLocally(`PATH=${shq(bin)}:/usr/bin:/bin GROK_HOME=${shq(home)} sh -c ${shq(remoteHarnessScript())}`, '')
    writeFileSync(join(home, 'auth.json'), '{ }\n')
    expect((await probe()).out).not.toContain('grok\tcreds')
    writeFileSync(join(home, 'auth.json'), '{"k":{"v":1}}')
    const r = await probe()
    expect(r.out).toContain('grok\tcreds\tyes')
    expect(r.out).not.toContain('"v"')
  })
  it('Worktree-Skript schreibt info/exclude auch bei Projekt im Unterordner ins Repo', async () => {
    const repo = join(tmp, 'sub repo')
    mkdirSync(join(repo, 'app', 'web'), { recursive: true })
    const git = (cmd: string) => runPlanLocally(`cd ${shq(repo)} && ${cmd}`, '')
    await git('git init -q && echo a > app/web/a && git add . && git -c user.name=T -c user.email=t@t.invalid commit -qm i')
    await runPlanLocally(`sh -c ${shq(remoteWorktreeScript(join(repo, 'app', 'web'), 'thr_y', 'leitstand/y'))}`, '')
    expect((await git('cat .git/info/exclude')).out).toContain('.leitstand/')
    expect((await runPlanLocally(`ls ${shq(join(tmp, '.git'))} 2>/dev/null; echo ende`, '')).out.trim()).toBe('ende')
  })
})
