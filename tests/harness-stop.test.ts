// spawnJsonlRun: a stop intended by Leitstand is not an error (no "exited with code 130" in the thread).
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { initContext } from '../src/main/context'
import { CodexAdapter } from '../src/main/harness/codex'
import type { HarnessEvent } from '../src/main/harness/types'
import { OpenCodeAdapter } from '../src/main/harness/opencode'
import { spawnJsonlRun } from '../src/main/harness/util'

// Small process that, like a CLI, exits with code 130 on SIGINT and otherwise runs forever
const SCRIPT = `process.on('SIGINT', () => process.exit(130)); console.log(JSON.stringify({ t: 'start' })); setInterval(() => {}, 1000)`

async function collect(stopFirst: boolean): Promise<HarnessEvent[]> {
  const run = spawnJsonlRun({
    label: 'Probe',
    cmd: process.execPath,
    args: ['-e', SCRIPT],
    cwd: tmpdir(),
    env: { ELECTRON_RUN_AS_NODE: '1' },
    onJson: (o) => (o.t === 'start' ? [{ type: 'text', text: 'läuft' }] : [])
  })
  const out: HarnessEvent[] = []
  const it = run.events[Symbol.asyncIterator]()
  // first wait until the process is really running
  out.push((await it.next()).value as HarnessEvent)
  if (stopFirst) await run.stop()
  else process.kill(run.pid!, 'SIGINT') // abort from outside, not by Leitstand
  for (;;) {
    const r = await it.next()
    if (r.done) break
    out.push(r.value)
  }
  return out
}

describe('spawnJsonlRun stop', () => {
  it('stop by Leitstand: no error via the exit code', async () => {
    const evs = await collect(true)
    expect(evs.filter((e) => e.type === 'error')).toEqual([])
    expect(evs.at(-1)).toEqual({ type: 'exit', code: 130 })
  })
  it('SIGINT/SIGTERM from outside: an interruption, no technical error message', async () => {
    const evs = await collect(false)
    expect(evs.filter((e) => e.type === 'error')).toEqual([])
    expect(evs.at(-1)).toEqual({ type: 'exit', code: 130, killed: true })
  })
  const end = async (script: string, signal?: NodeJS.Signals, extra: Partial<Parameters<typeof spawnJsonlRun>[0]> = {}) => {
    const run = spawnJsonlRun({ label: 'Probe', cmd: process.execPath, args: ['-e', script], cwd: tmpdir(), env: { ELECTRON_RUN_AS_NODE: '1' }, onJson: () => [{ type: 'text', text: 'läuft' }], ...extra })
    const out: HarnessEvent[] = []
    for await (const e of run.events) {
      out.push(e)
      if (e.type === 'text' && signal) process.kill(run.pid!, signal)
    }
    return out
  }
  const READY = `console.log('{}'); setInterval(() => {}, 1000);`
  it('exit code 143 with output of a hook (as Claude Code does) and an unhandled SIGTERM count the same', async () => {
    const hook = await end(`process.on('SIGTERM', () => { console.error('SessionEnd hook [x] failed: Hook cancelled'); process.exit(143) }); ${READY}`, 'SIGTERM')
    expect(hook.slice(1)).toEqual([{ type: 'exit', code: 143, killed: true }])
    for (const s of ['SIGTERM', 'SIGHUP'] as const) expect((await end(READY, s)).slice(1)).toEqual([{ type: 'exit', code: null, killed: true }])
  })
  it('a real failure of the harness stays an error', async () => {
    const evs = await end(`console.error('kaputt'); process.exit(1)`)
    expect(evs).toEqual([{ type: 'error', message: 'Probe beendet mit Code 1:\nkaputt' }, { type: 'exit', code: 1 }])
  })
})

// Real Codex (December 2026) catches SIGTERM: no further line, exit code 1
describe.skipIf(process.platform === 'win32')('Codex ended from outside', () => {
  const fakeCodex = (body: string) => {
    // Shell wrapper: the path of this runtime may contain spaces, which a #! line cannot take; exec keeps the pid
    const dir = mkdtempSync(join(tmpdir(), 'codex-term-'))
    const file = join(dir, 'codex')
    writeFileSync(join(dir, 'fake.cjs'), `process.on('SIGTERM', () => process.exit(1)); const out = (o) => console.log(JSON.stringify(o)); out({ type: 'thread.started', thread_id: 't1' }); out({ type: 'turn.started' });\n${body}`)
    writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'fake.cjs')}"\n`)
    chmodSync(file, 0o755)
    return file
  }
  const input = () => ({ threadId: 'thr_x', projectId: 'prj_x', location: { kind: 'local' as const, cwd: tmpdir() }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' }, env: { ELECTRON_RUN_AS_NODE: '1' }, role: 'coordinator' as const })
  const run = async (body: string, kill: boolean) => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'codex-term-data-')), deviceName: 'test' })
    const r = new CodexAdapter({ binary: fakeCodex(body) }).start(input())
    const out: HarnessEvent[] = []
    for await (const e of r.events) {
      out.push(e)
      if (kill && e.type === 'session') setTimeout(() => process.kill(r.pid!, 'SIGTERM'), 100)
    }
    return out
  }
  it('open turn, code 1, no failure reported: interrupted', async () => {
    expect((await run(`setInterval(() => {}, 1000)`, true)).at(-1)).toEqual({ type: 'exit', code: 1, killed: true })
  })
  it('code 1 with a reason on stderr: a failure', async () => {
    const evs = await run(`console.error('Error: config broken'); setTimeout(() => process.exit(1), 50)`, false)
    expect(evs.at(-1)).toEqual({ type: 'exit', code: 1 })
    expect(evs.some((e) => e.type === 'error' && e.message.includes('config broken'))).toBe(true)
  })
  it('turn.failed with code 1: a failure', async () => {
    const evs = await run(`out({ type: 'turn.failed', error: { message: 'boom' } }); setTimeout(() => process.exit(1), 50)`, false)
    expect(evs.at(-1)).toEqual({ type: 'exit', code: 1 })
    expect(evs).toContainEqual({ type: 'result', text: 'boom', isError: true })
  })
})

describe.skipIf(process.platform === 'win32')('OpenCode server ended', () => {
  /** A server that never answers; ends it as soon as its process is known. */
  const run = async (end: (r: { pid?: number; stop: () => Promise<void> }) => void) => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'opencode-term-data-')), deviceName: 'test' })
    const file = join(mkdtempSync(join(tmpdir(), 'opencode-term-')), 'opencode')
    writeFileSync(file, '#!/bin/sh\nexec sleep 30\n')
    chmodSync(file, 0o755)
    const r = new OpenCodeAdapter({ binary: file }).start({ threadId: 'thr_x', projectId: 'prj_x', location: { kind: 'local', cwd: tmpdir() }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' }, role: 'coordinator' })
    while (!r.pid) await new Promise((res) => setTimeout(res, 20))
    end(r)
    const out: HarnessEvent[] = []
    for await (const e of r.events) out.push(e)
    return out
  }
  it('from outside: interrupted; by Leitstand: no error', async () => {
    expect(await run((r) => process.kill(r.pid!, 'SIGTERM'))).toEqual([{ type: 'exit', code: null, killed: true }])
    expect((await run((r) => void r.stop())).filter((e) => e.type === 'error')).toEqual([])
  })
})
