// Test runs leave no programs behind: children still running when a worker ends (also after an aborted run) are ended.
// And: `npm test` runs inside Electron, so process.execPath without ELECTRON_RUN_AS_NODE opens a real Electron app with a
// Dock icon that never exits. Such a start fails here instead.
// And: no test signals a process by number unless it is a running child of this worker.
import childProcess, { type ChildProcess } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const KEY = Symbol.for('alraune.test.children')
const g = globalThis as unknown as Record<symbol, Set<ChildProcess> | undefined>

if (!g[KEY]) {
  const children = (g[KEY] = new Set<ChildProcess>())
  const guard = (cmd: unknown, options: unknown): void => {
    if (!process.versions.electron || cmd !== process.execPath) return
    const env = (options as { env?: NodeJS.ProcessEnv } | undefined)?.env ?? process.env
    if (!env.ELECTRON_RUN_AS_NODE) throw new Error('Test starts process.execPath without ELECTRON_RUN_AS_NODE=1: that would open an Electron app that stays open')
  }
  const optionsOf = (args: unknown[]): unknown => args.slice(1).find((a) => !!a && typeof a === 'object' && !Array.isArray(a))
  // spawn covers exec, execFile and fork too: they all end up in ChildProcess.prototype.spawn
  const proto = (childProcess as unknown as { ChildProcess: { prototype: { spawn: (o: unknown) => unknown } } }).ChildProcess.prototype
  const start = proto.spawn
  proto.spawn = function (this: ChildProcess, o: unknown) {
    const { file, envPairs } = o as { file: string; envPairs?: string[] }
    guard(file, envPairs ? { env: Object.fromEntries(envPairs.map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])) } : undefined)
    const r = start.call(this, o)
    children.add(this)
    this.once('exit', () => children.delete(this))
    return r
  }
  for (const name of ['spawnSync', 'execFileSync'] as const) {
    const orig = childProcess[name] as (...a: unknown[]) => unknown
    ;(childProcess as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => (guard(a[0], optionsOf(a)), orig(...a))
  }
  syncBuiltinESMExports()
  const spawnSyncOrig = childProcess.spawnSync
  const kill = process.kill.bind(process)
  // node-pty starts its shells natively, without a ChildProcess: a direct child of this worker counts as well
  const isChild = (pid: number): boolean => {
    if (process.platform === 'win32' || !Number.isSafeInteger(pid) || pid <= 1) return false
    const r = spawnSyncOrig('/bin/ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' })
    return Number(String(r.stdout ?? '').trim()) === process.pid
  }
  process.kill = (pid: number, sig?: string | number): true => {
    // A negative number is the group of a child: only while that child, its leader, still runs
    if (sig === 0 || pid === process.pid || [...children].some((c) => !!c.pid && c.pid === Math.abs(pid) && c.exitCode === null && c.signalCode === null) || isChild(pid)) return kill(pid, sig)
    throw new Error(`Test signals process ${pid}, which it did not start`)
  }
  const endAll = (): void => {
    for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
  }
  process.on('exit', endAll)
  // The main vitest process is gone (killed): nobody would end this worker's children
  process.on('disconnect', () => (endAll(), process.exit(1)))
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(sig, () => (endAll(), process.exit(1)))
}
