// Starts test programs of the check scripts so that nothing stays open: closed at the end, on errors, on a time limit
// and on Ctrl+C or a kill of the script. One instance per script, used for all of its steps.
// Only through the handle of a process this script started itself, never by number or name. What a
// hard-killed earlier run left open is only reported.
const { execFileSync } = require('child_process')
const { createHash } = require('crypto')
const { readFileSync, rmSync, writeFileSync } = require('fs')
const { tmpdir } = require('os')
const { basename, join } = require('path')

const repo = join(__dirname, '../..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** A script that hangs must not leave its window open for hours. */
const LIMIT_MS = Number(process.env.ALRAUNE_TEST_LIMIT_MS) || 15 * 60_000
const tracked = new Map() // ChildProcess → state file
const children = new WeakMap() // app → ChildProcess

const startOf = (pid) => {
  try {
    return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null
  } catch {
    return null // no such process (or no ps)
  }
}
const running = (child) => child.exitCode === null && child.signalCode === null

/** Remember a started process (ChildProcess). */
function track(child, name = basename(process.argv[1] || 'script')) {
  const file = stateFile(name)
  tracked.set(child, file)
  writeFileSync(file, JSON.stringify({ pid: child.pid, start: startOf(child.pid) }))
  setTimeout(() => {
    if (!tracked.has(child)) return
    console.error(`Time limit of ${Math.round(LIMIT_MS / 1000)} s reached, closing the test app.`)
    void release(child).finally(() => process.exit(1))
  }, LIMIT_MS).unref()
}
const stateFile = (name) => join(tmpdir(), `alraune-test-app-${createHash('sha256').update(`${repo}\0${name}`).digest('hex').slice(0, 16)}.json`)

/** Without a handle nothing is ended: the person running the script decides. */
function reportLeftover(name = basename(process.argv[1] || 'script')) {
  let old
  try {
    old = JSON.parse(readFileSync(stateFile(name), 'utf8'))
  } catch {
    return
  }
  if (Number.isSafeInteger(old.pid) && old.pid > 1 && old.start && startOf(old.pid) === old.start) console.warn(`Still open from an aborted earlier run: process ${old.pid}. Please close it yourself.`)
  rmSync(stateFile(name), { force: true })
}

async function release(child) {
  const file = tracked.get(child)
  if (!file) return
  for (const [sig, ms] of [['SIGTERM', 5000], ['SIGKILL', 2000]]) {
    if (!running(child)) break
    child.kill(sig)
    for (const end = Date.now() + ms; Date.now() < end && running(child); ) await sleep(100)
  }
  tracked.delete(child)
  rmSync(file, { force: true })
}

/** Like _electron.launch, with cleanup. */
async function launchTestApp(electron, options) {
  // A script may need two instances at once (check-peers): each has its own state file
  const name = basename(process.argv[1] || 'script') + (tracked.size ? `-${tracked.size}` : '')
  reportLeftover(name)
  const app = await electron.launch(options)
  // app.process() throws once the app is gone, so remember it now
  const child = app.process()
  children.set(app, child)
  track(child, name)
  return app
}

/** Quit normally; whatever does not react within 5 seconds is ended. */
async function closeTestApp(app) {
  await Promise.race([app.close().catch(() => {}), sleep(5000)])
  await release(children.get(app))
}

for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]])
  process.once(sig, () => void Promise.all([...tracked.keys()].map(release)).finally(() => process.exit(code)))
// Last resort for process.exit() in the middle: nothing asynchronous works here anymore
process.on('exit', () => {
  for (const [child, file] of tracked) {
    if (running(child)) child.kill('SIGKILL')
    rmSync(file, { force: true })
  }
})

module.exports = { launchTestApp, closeTestApp, reportLeftover, track, release }
