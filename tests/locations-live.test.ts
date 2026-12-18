// Live-Prüfung der Arbeitsorte gegen echte Ziele. Läuft nur mit
//   LEITSTAND_LIVE_SSH=<host>   (z. B. mini; arbeitet nur in ~/Projekte/leitstand/.locations-test am Ziel)
//   LEITSTAND_LIVE_DOCKER=<image> (lokal vorhandenes kleines Image, z. B. nginx:stable-alpine; wird nie gezogen)
// Eine Fake-„CLI“ (Shellskript) gibt JSONL aus, weil am Ziel keine echten CLIs installiert sind.
import { execFileSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { HarnessEvent } from '../src/main/harness/types'
import { spawnJsonlRun } from '../src/main/harness/util'
import { createProjectContainer, dockerStatus, inspectContainer, mountsCover, removeContainer } from '../src/main/locations/docker'
import { ensureRemoteFolder, prepareRemoteWorktree, probeContainer, probeSsh, runRemoteScript, shq, STALE_RUN_SWEEP, terminalCommand } from '../src/main/locations/remote'
import { prepareWorkdir } from '../src/main/threads/worktree'
import { fetchRemoteFile, parseRemoteUrl, remoteCollect, remoteMark } from '../src/main/threads/remote-result-files'

const SSH_HOST = process.env.LEITSTAND_LIVE_SSH
const DOCKER_IMAGE = process.env.LEITSTAND_LIVE_DOCKER
const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH ?? '/private/tmp/claude-501/s/379929353252/scratchpad'

const FAKE_CLI = `#!/bin/sh
# Fake-CLI für Leitstand-Tests: gibt JSONL aus
mode="$1"; cfg="$2"
if [ "$mode" = sleep ]; then
  trap 'echo "{\\"kind\\":\\"int\\"}"; exit 130' INT
  echo '{"kind":"started"}'
  while :; do sleep 1; done
fi
in=$(cat)
url=$(sed -n 's/.*"url":"\\([^"]*\\)".*/\\1/p' "$cfg")
if command -v curl >/dev/null 2>&1; then mcp=$(curl -s -m 5 "$url"); else mcp=$(wget -q -T 5 -O - "$url"); fi
printf '{"kind":"pwd","v":"%s"}\\n' "$(pwd)"
printf '{"kind":"env","v":"%s"}\\n' "$LIVE_TOKEN"
printf '{"kind":"stdin","v":"%s"}\\n' "$in"
printf '{"kind":"mcp","v":"%s"}\\n' "$mcp"
echo '{"kind":"result"}'
`

let mcpServer: Server
let mcpPort = 0
let cfgFile = ''
let oldTmp: string | undefined
beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true })
  oldTmp = process.env.TMPDIR
  process.env.TMPDIR = mkdtempSync(join(SCRATCH, 'loc-live-tmp-'))
  // Stellvertreter für den Leitstand-MCP-Server (nur 127.0.0.1)
  mcpServer = createServer((_req, res) => res.end('mcp-ok'))
  await new Promise<void>((r) => mcpServer.listen(0, '127.0.0.1', () => r()))
  mcpPort = (mcpServer.address() as { port: number }).port
  const d = mkdtempSync(join(process.env.TMPDIR!, 'leitstand-mcp-'))
  cfgFile = join(d, 'mcp.json')
  writeFileSync(cfgFile, JSON.stringify({ url: `http://127.0.0.1:${mcpPort}/mcp`, token: 'geheim' }), { mode: 0o600 })
})
afterAll(() => {
  mcpServer?.close()
  process.env.TMPDIR = oldTmp
})

async function collect(run: { events: AsyncIterable<HarnessEvent> }, ms = 30000): Promise<{ json: Record<string, any>[]; events: HarnessEvent[] }> {
  const events: HarnessEvent[] = []
  const json: Record<string, any>[] = []
  const timer = new Promise<void>((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung')), ms))
  await Promise.race([
    (async () => {
      for await (const e of run.events) {
        events.push(e)
        if (e.type === 'text') json.push(JSON.parse(e.text))
      }
    })(),
    timer
  ])
  return { json, events }
}
const val = (json: Record<string, any>[], kind: string) => json.find((j) => j.kind === kind)?.v

async function ptyRun(cmd: string, args: string[], input: string, until: RegExp): Promise<string> {
  const { spawn } = await import('node-pty')
  const p = spawn(cmd, args, { name: 'xterm-256color', cols: 120, rows: 30, cwd: process.env.HOME, env: process.env as Record<string, string> })
  let out = ''
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      p.kill()
      resolve(out)
    }, 20000)
    p.onData((d) => {
      out += d
      if (until.test(out)) {
        clearTimeout(t)
        p.kill()
        resolve(out)
      }
    })
    // Strg-U vorweg: beantwortet ggf. eine Rückfrage der Login-Shell (z. B. oh-my-zsh-Update) mit „nein“, sonst leert es nur die Zeile
    setTimeout(() => p.write("\u0015"), 1200)
    setTimeout(() => p.write(input), 1800)
  })
}

describe.skipIf(!SSH_HOST)('SSH live', () => {
  const host = SSH_HOST!
  let base = ''
  beforeAll(async () => {
    const h = await runRemoteScript({ kind: 'ssh', host }, 'printf %s "$HOME"')
    base = `${h!.stdout}/Projekte/leitstand/.locations-test`
    process.env.LEITSTAND_REMOTE_RUN_BASE = `${base}/runs`
  })
  afterAll(() => {
    delete process.env.LEITSTAND_REMOTE_RUN_BASE
  })

  it('erkennt Host, CLIs und Ordner; legt Arbeitsordner an', async () => {
    const before = await probeSsh(host, `${base}/repo`)
    expect(before.reachable).toBe(true)
    expect(before.git).toBe(true)
    console.log('[live ssh] vorher', JSON.stringify(before))
    expect((await ensureRemoteFolder({ kind: 'ssh', host }, `${base}/repo`)).ok).toBe(true)
    const after = await probeSsh(host, `${base}/repo`)
    expect(after.folder).toBe('exists')
    expect(after.writable).toBe(true)
    console.log('[live ssh] CLIs am Ziel:', after.clis.map((c) => c.id).join(', ') || 'keine', '| OS', after.os)
    const bad = await probeSsh('leitstand-gibt-es-nicht.invalid', '/')
    expect(bad.reachable).toBe(false)
  })

  it('legt Worktree per git über ssh an und nutzt ihn weiter', async () => {
    const setup = await runRemoteScript(
      { kind: 'ssh', host },
      [
        `cd ${shq(base)}/repo || exit 1`,
        '[ -d .git ] || { git init -q && echo "# Test" > README.md && git add README.md && git -c user.name=leitstand -c user.email=t@t commit -qm init; }',
        `mkdir -p ${shq(base)}/bin && cat > ${shq(base)}/bin/fakecli && chmod +x ${shq(base)}/bin/fakecli`
      ].join('\n'),
      { stdin: FAKE_CLI }
    )
    expect(setup?.code).toBe(0)
    const wt = await prepareRemoteWorktree(host, `${base}/repo`, 'thr_live01', 'leitstand/live-test-01')
    console.log('[live ssh] Worktree:', JSON.stringify(wt))
    expect(wt.kind).toBe('worktree')
    expect(wt.path).toBe(`${base}/repo.leitstand-worktrees/thr_live01`)
    const again = await prepareRemoteWorktree(host, `${base}/repo`, 'thr_live01', 'leitstand/live-test-01')
    expect(again.note).toMatch(/weiter genutzt/)
    expect(again.branch).toBe('leitstand/live-test-01')
  })

  it('Lauf über spawnJsonlRun: cwd, Umgebung, stdin, Konfigdatei und MCP-Tunnel', async () => {
    const cwd = `${base}/repo.leitstand-worktrees/thr_live01`
    const run = spawnJsonlRun({
      label: 'FakeCLI',
      cmd: '/lokal/irgendwo/fakecli',
      args: ['run', cfgFile],
      cwd,
      location: { kind: 'ssh', host, cwd },
      env: { PATH: `${base}/bin:/usr/bin:/bin`, LIVE_TOKEN: 'abc def $x' },
      stdin: 'Hallo Mini',
      onJson: (o) => [{ type: 'text', text: JSON.stringify(o) }]
    })
    const { json, events } = await collect(run)
    console.log('[live ssh] Lauf:', JSON.stringify(json))
    expect(val(json, 'pwd')).toBe(cwd)
    expect(val(json, 'env')).toBe('abc def $x')
    expect(val(json, 'stdin')).toBe('Hallo Mini')
    expect(val(json, 'mcp')).toBe('mcp-ok')
    expect(events.at(-1)).toEqual({ type: 'exit', code: 0 })
    await new Promise((r) => setTimeout(r, 1500))
    const left = await runRemoteScript({ kind: 'ssh', host }, `ls ${shq(base)}/runs 2>/dev/null | wc -l`)
    expect(left!.stdout.trim()).toBe('0') // Laufordner aufgeräumt
  })

  it('Abbruch beendet den Prozess am Ziel', async () => {
    const cwd = `${base}/repo`
    const run = spawnJsonlRun({
      label: 'FakeCLI',
      cmd: 'fakecli',
      args: ['sleep', 'x'],
      cwd,
      location: { kind: 'ssh', host, cwd },
      env: { PATH: `${base}/bin:/usr/bin:/bin` },
      onJson: (o) => [{ type: 'text', text: JSON.stringify(o) }]
    })
    const it = run.events[Symbol.asyncIterator]()
    const first = await it.next()
    expect(JSON.parse((first.value as any).text).kind).toBe('started')
    const t0 = Date.now()
    await run.stop()
    const rest: HarnessEvent[] = []
    for (let r = await it.next(); !r.done; r = await it.next()) rest.push(r.value)
    console.log('[live ssh] Stopp nach', Date.now() - t0, 'ms:', JSON.stringify(rest))
    expect(rest.some((e) => e.type === 'text' && e.text.includes('"int"'))).toBe(true)
    const ps = await runRemoteScript({ kind: 'ssh', host }, 'pgrep -f "fakecli [s]leep" || true')
    expect(ps!.stdout.trim()).toBe('')
  })

  it('Terminal per ssh -t im Arbeitsordner', async () => {
    const cwd = `${base}/repo`
    const t = terminalCommand({ kind: 'ssh', host, cwd })!
    const out = await ptyRun(t.cmd, t.args, 'echo "PW""D=$(pwd)"; exit\r', /PWD=\S+/)
    console.log('[live ssh] Terminal:', out.match(/PWD=\S+/)?.[0])
    expect(out).toContain(`PWD=${base}/repo`)
  })
})

describe.skipIf(!DOCKER_IMAGE)('Docker live', () => {
  const image = DOCKER_IMAGE!
  const name = `leitstand-locations-test-${process.pid}`
  let project = ''
  let dataDir = ''
  beforeAll(async () => {
    project = realpathSync(mkdtempSync(join(SCRATCH, 'loc-docker-proj-')))
    dataDir = realpathSync(mkdtempSync(join(SCRATCH, 'loc-docker-data-')))
    execFileSync('git', ['init', '-q'], { cwd: project })
    writeFileSync(join(project, 'README.md'), '# Docker-Test\n')
    execFileSync('git', ['add', '.'], { cwd: project })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: project })
    mkdirSync(join(project, 'bin'))
    writeFileSync(join(project, 'bin', 'fakecli'), FAKE_CLI)
    chmodSync(join(project, 'bin', 'fakecli'), 0o755)
  })
  afterAll(() => {
    try {
      execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }) // eigener Testcontainer
    } catch {
      /* schon weg */
    }
  })

  it('erkennt Docker, legt Container ohne Pull an und prüft ihn', async () => {
    const st = await dockerStatus()
    console.log('[live docker]', JSON.stringify(st))
    expect(st.available).toBe(true)
    await expect(createProjectContainer({ name: `${name}-x`, image: 'leitstand-gibt-es-nicht:0', projectId: 'p', projectPath: project, worktreesDir: join(dataDir, 'wt') })).rejects.toThrow(/Image laden|nicht lokal/)
    const c = await createProjectContainer({ name, image, projectId: 'prj_live', projectPath: project, worktreesDir: join(dataDir, 'worktrees', 'prj_live') })
    expect(c.running).toBe(true)
    const ins = await inspectContainer(name)
    expect(ins.running).toBe(true)
    expect(mountsCover(ins.mounts, project)).toBe(true)
    const p = await probeContainer(name, project)
    console.log('[live docker] Probe:', JSON.stringify(p))
    expect(p.reachable).toBe(true)
    expect(p.folder).toBe('exists')
  })

  it('Worktree lokal, im Container sichtbar; Lauf mit MCP über host.docker.internal', async () => {
    const wd = await prepareWorkdir({ projectPath: project, dataDir, projectId: 'prj_live', threadId: 'thr_dock01', title: 'Docker Test', location: `docker:${name}` })
    expect(wd.kind).toBe('worktree')
    const run = spawnJsonlRun({
      label: 'FakeCLI',
      cmd: 'fakecli',
      args: ['run', cfgFile],
      cwd: wd.path,
      location: { kind: 'docker', host: name, cwd: wd.path },
      env: { PATH: `${project}/bin:/usr/bin:/bin`, LIVE_TOKEN: 'tok' },
      stdin: 'Hallo Container',
      onJson: (o) => [{ type: 'text', text: JSON.stringify(o) }]
    })
    const { json, events } = await collect(run)
    console.log('[live docker] Lauf:', JSON.stringify(json))
    expect(val(json, 'pwd')).toBe(wd.path)
    expect(val(json, 'stdin')).toBe('Hallo Container')
    expect(val(json, 'env')).toBe('tok')
    console.log('[live docker] MCP über host.docker.internal:', val(json, 'mcp') || '(nicht erreichbar)')
    expect(events.at(-1)).toEqual({ type: 'exit', code: 0 })
  })

  it('Abbruch und Terminal im Container', async () => {
    const run = spawnJsonlRun({
      label: 'FakeCLI',
      cmd: 'fakecli',
      args: ['sleep', 'x'],
      cwd: project,
      location: { kind: 'docker', host: name, cwd: project },
      env: { PATH: `${project}/bin:/usr/bin:/bin` },
      onJson: (o) => [{ type: 'text', text: JSON.stringify(o) }]
    })
    const it = run.events[Symbol.asyncIterator]()
    await it.next()
    await run.stop()
    const rest: HarnessEvent[] = []
    for (let r = await it.next(); !r.done; r = await it.next()) rest.push(r.value)
    expect(rest.some((e) => e.type === 'text' && e.text.includes('"int"'))).toBe(true)
    const t = terminalCommand({ kind: 'docker', host: name, cwd: project })!
    const out = await ptyRun(t.cmd, t.args, 'echo "PW""D=$(pwd)"; exit\r', /PWD=\S+/)
    expect(out).toContain(`PWD=${project}`)
  })

  it('Ergebnis-Dateien am Ziel: Markierung, neue Dateien gefiltert, Holen über den Kanal', async () => {
    const t = { kind: 'docker' as const, host: name }
    const tid = 'thr_res01'
    // Vorher schon da: zählt nicht
    const pre = await runRemoteScript(t, `cd ${shq(project)} && mkdir -p alt && printf alt > alt/vorher.png`)
    expect(pre?.code).toBe(0)
    await new Promise((r) => setTimeout(r, 1100)) // -newer vergleicht sekundengenau
    expect(await remoteMark(t, tid)).toBe(true)
    await new Promise((r) => setTimeout(r, 1100))
    const make = [
      `cd ${shq(project)}`,
      'mkdir -p renders node_modules/x .cache',
      'printf PNGDATA > renders/frame_001.png',
      'head -c 300000 /dev/zero > renders/gross.zip',
      'printf x > node_modules/x/nicht.png',
      'printf x > .cache/nicht.png',
      'printf "console.log(1)" > neu.js' // Git-Projekt: Quelltext zeigt der Reiter Änderungen, keine Kachel
    ].join(' && ')
    expect((await runRemoteScript(t, make))?.code).toBe(0)
    const files = await remoteCollect(t, project, tid, ['renders/frame_001.png', '/etc/hosts'], new Set())
    const names = files.map((f) => f.path.slice(f.path.indexOf(project) + project.length + 1))
    console.log('[live docker] Ergebnisse:', JSON.stringify(names))
    expect(names).toEqual(['renders/frame_001.png', 'renders/gross.zip'])
    expect(files[1].size).toBe(300000)
    // Markierung ist weg: ein zweites Sammeln findet nur noch Gemeldetes
    expect((await remoteCollect(t, project, tid, [], new Set())).length).toBe(0)
    // Geteilter Ordner: trotz Markierung nur Gemeldetes, Markierung danach weg
    expect(await remoteMark(t, 'thr_res02')).toBe(true)
    await new Promise((r) => setTimeout(r, 1100))
    await runRemoteScript(t, `cd ${shq(project)} && printf y > renders/fremd.png && printf z > renders/meins.png`)
    const own = await remoteCollect(t, project, 'thr_res02', ['renders/meins.png'], new Set(), { scan: false })
    expect(own.map((f) => f.path.split('/').pop())).toEqual(['meins.png'])
    expect((await runRemoteScript(t, 'ls "${TMPDIR:-/tmp}"/leitstand-mark-thr_res02 2>/dev/null'))?.code).not.toBe(0)
    // Holen über den Kanal, Größe geprüft
    const target = parseRemoteUrl(files[0].path)!
    const dest = join(dataDir, 'geholt', 'frame_001.png')
    expect(await fetchRemoteFile(t, target.path, dest, 7)).toBe(dest)
    expect(readFileSync(dest, 'utf8')).toBe('PNGDATA')
    // Falsche Größe (Datei inzwischen geändert) oder Link: nichts behalten
    expect(await fetchRemoteFile(t, target.path, join(dataDir, 'geholt', 'falsch.png'), 99)).toBeNull()
    expect(existsSync(join(dataDir, 'geholt', 'falsch.png'))).toBe(false)
    await runRemoteScript(t, `cd ${shq(project)} && ln -sf /etc/hosts renders/link.png`)
    expect(await fetchRemoteFile(t, `${project}/renders/link.png`, join(dataDir, 'geholt', 'link.png'), 1)).toBeNull()
  })

  it('räumt Reste abgebrochener Läufe weg und entfernt nur eigene Container', async () => {
    // Laufordner im Container: alt ohne Prozess (weg), alt mit lebendem Prozess (bleibt), neu (bleibt)
    const seed = [
      'd="${TMPDIR:-/tmp}"; mkdir -p "$d/leitstand-run-alt" "$d/leitstand-run-lebt" "$d/leitstand-run-neu"',
      'sleep 300 >/dev/null 2>&1 & echo $! > "$d/leitstand-run-lebt/pid"',
      'touch -d "2026-01-01 00:00:00" "$d/leitstand-run-alt" "$d/leitstand-run-lebt" 2>/dev/null || touch -t 202601010000 "$d/leitstand-run-alt" "$d/leitstand-run-lebt"'
    ].join('\n')
    expect((await runRemoteScript({ kind: 'docker', host: name }, seed, { timeoutMs: 15000 }))?.code).toBe(0)
    const r = await runRemoteScript({ kind: 'docker', host: name }, `${STALE_RUN_SWEEP}\nls "\${TMPDIR:-/tmp}"`, { timeoutMs: 15000 })
    expect(r?.stdout).toContain('swept=1')
    expect(r?.stdout).not.toMatch(/leitstand-run-alt/)
    expect(r?.stdout).toMatch(/leitstand-run-lebt/)
    expect(r?.stdout).toMatch(/leitstand-run-neu/)
    // Fremder Container (ohne Label) bleibt, eigener wird entfernt
    const foreign = `${name}-fremd`
    execFileSync('docker', ['create', '--pull', 'never', '--name', foreign, '--entrypoint', 'true', image], { stdio: 'ignore' })
    try {
      await expect(removeContainer(foreign)).rejects.toThrow(/nicht angelegt/)
      expect((await inspectContainer(foreign)).exists).toBe(true)
    } finally {
      execFileSync('docker', ['rm', '-f', foreign], { stdio: 'ignore' }) // eigener Testcontainer
    }
    await removeContainer(name)
    expect((await inspectContainer(name)).exists).toBe(false)
  })
})
