// Check scripts leave no test instance behind, on errors and on abort – and end it only through its own handle.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const LIB = resolve('scripts/lib/test-app.cjs')
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (ok: () => boolean, ms = 15_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (ok()) return true
  return ok()
}

/** Stand-in for Playwright: "launches" a detached process that ignores SIGTERM */
const SCRIPT = `
const { spawn } = require('node:child_process'), { writeFileSync } = require('node:fs')
const { closeTestApp, launchTestApp } = require(${JSON.stringify(LIB)})
const electron = { launch: async () => {
  const c = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setTimeout(() => {}, 40000)"], { detached: true, stdio: 'ignore' })
  let gone = false
  // Like Playwright: after close() even process() throws
  return { process: () => { if (gone) throw new Error('gone'); return c }, close: async () => { gone = true; throw new Error('gone') } }
} }
;(async () => {
  const app = await launchTestApp(electron, {})
  writeFileSync(process.argv[2], String(app.process().pid))
  if (process.argv[3] === 'exit') process.exit(1)
  if (process.argv[3] === 'wait') return void setInterval(() => {}, 1000)
  await closeTestApp(app)
})()`

describe.skipIf(process.platform === 'win32')('cleanup of the check scripts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alraune-testapp-'))
  // The state file is per script name: a unique one, so that parallel test runs do not meet
  const script = join(dir, `probe-${process.pid}-${Date.now()}.cjs`)
  writeFileSync(script, SCRIPT)
  let n = 0
  const go = async (mode: string) => {
    const out = join(dir, `pid-${n++}`)
    const p = spawn(process.execPath, [script, out, mode], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' })
    expect(await until(() => existsSync(out) && !!readFileSync(out, 'utf8'))).toBe(true)
    return { p, app: Number(readFileSync(out, 'utf8')) }
  }

  it('normal end and process.exit() in the middle', async () => {
    const runs = [await go('close'), await go('exit')]
    for (const { p, app } of runs) {
      expect(await until(() => p.exitCode !== null)).toBe(true)
      expect(await until(() => !isAlive(app))).toBe(true)
    }
  })
  it('SIGTERM to the script', async () => {
    const { p, app } = await go('wait')
    p.kill('SIGTERM')
    expect(await until(() => !isAlive(app))).toBe(true)
  })
  it('time limit: a hanging script closes its app and fails', async () => {
    const out = join(dir, 'limit')
    const p = spawn(process.execPath, [script, out, 'wait'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ALRAUNE_TEST_LIMIT_MS: '1500' }, stdio: 'ignore' })
    expect(await until(() => p.exitCode !== null, 25_000)).toBe(true)
    expect(p.exitCode).toBe(1)
    expect(isAlive(Number(readFileSync(out, 'utf8')))).toBe(false)
  })
  it('killed hard: the next run reports the old instance and leaves it alone', async () => {
    const old = await go('wait')
    old.p.kill('SIGKILL')
    await until(() => old.p.signalCode !== null)
    let said = ''
    const p = spawn(process.execPath, [script, join(dir, 'next'), 'exit'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'pipe'] })
    p.stderr.on('data', (d) => (said += d))
    expect(await until(() => p.exitCode !== null)).toBe(true)
    expect(said).toContain(`process ${old.app}.`)
    expect(isAlive(old.app)).toBe(true) // ends by itself after 40 s
  })
  it('the helper never signals by number', () => {
    expect(readFileSync(LIB, 'utf8')).not.toMatch(/process\.kill|pkill|killall/)
  })
})
