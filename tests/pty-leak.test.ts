// node-pty 1.1.0 leaves one /dev/ptmx open per spawn on macOS; spawnWithoutLeak closes exactly that one (see pty-leak.ts).
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { leakedFds, spawnWithoutLeak } from '../src/main/threads/pty-leak'

/** Open PTY descriptors (master and slave) of this process. */
function ptyFds(): number {
  const out = execFileSync('/usr/sbin/lsof', ['-p', String(process.pid)]).toString()
  return out.split('\n').filter((l) => /\/dev\/(ptmx|ttys)/.test(l)).length
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function cycle(fix: boolean, n = 3): Promise<number> {
  const { spawn } = await import('node-pty')
  const before = ptyFds()
  for (let i = 0; i < n; i++) {
    const start = () => spawn('/bin/sh', [], { cols: 80, rows: 24, cwd: '/tmp', env: { PATH: '/usr/bin:/bin', HOME: '/tmp' } })
    const p = fix ? spawnWithoutLeak(start) : start()
    const exited = new Promise<void>((r) => p.onExit(() => r()))
    await sleep(100)
    p.kill()
    await exited
    await sleep(400) // node-pty closes the master slightly delayed
  }
  return ptyFds() - before
}

describe.skipIf(process.platform !== 'darwin')('PTY leak (macOS)', () => {
  it('without the workaround one /dev/ptmx stays open per spawn (proof of the leak)', async () => {
    expect(await cycle(false)).toBe(3)
  })
  it('with spawnWithoutLeak nothing stays open', async () => {
    expect(await cycle(true, 4)).toBe(0)
  })
  it('a running terminal stays untouched when a second one starts', async () => {
    const { spawn } = await import('node-pty')
    const start = () => spawn('/bin/sh', [], { cols: 80, rows: 24, cwd: '/tmp', env: { PATH: '/usr/bin:/bin', HOME: '/tmp' } })
    const a = spawnWithoutLeak(start)
    const b = spawnWithoutLeak(start)
    let outA = ''
    a.onData((d) => (outA += d))
    a.write('echo noch-da\n')
    await sleep(500)
    expect(outA).toContain('noch-da')
    for (const p of [a, b]) {
      const ex = new Promise<void>((r) => p.onExit(() => r()))
      p.kill()
      await ex
    }
  })
})

describe('leakedFds', () => {
  const ptmx = (minor: number) => (15 << 24) | minor
  const tty = (minor: number) => (16 << 24) | minor
  it('only new PTY masters of the same group except the new master', () => {
    const before = new Map([[16, ptmx(3)], [20, ptmx(7)]])
    const after = new Map([[16, ptmx(3)], [20, ptmx(7)], [17, ptmx(8)], [21, ptmx(9)], [22, tty(9)], [3, (3 << 24) | 2]])
    expect(leakedFds(before, after, 21)).toEqual([17])
  })
  it('nothing without a known master', () => {
    expect(leakedFds(new Map(), new Map([[17, ptmx(1)]]), 99)).toEqual([])
  })
  it('reused descriptor number with a different device counts as new', () => {
    expect(leakedFds(new Map([[17, ptmx(1)]]), new Map([[17, ptmx(4)], [18, ptmx(5)]]), 18)).toEqual([17])
  })
})
