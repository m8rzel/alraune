// Find and connect to the user's Google Chrome ("My Chrome") and start our own test Chrome (Chrome for Testing,
// chrome-for-testing.ts) with its own profile (pipe). The installed Google Chrome is never started here.
// Without Electron, so it is testable. The error messages are passed on like this to the threads (and thus to the user).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { PRODUCT_NAME } from '@shared/brand'
import { CHROME_INSPECT_URL } from '@shared/browser-engine'
import { CdpConnection, pipeTransport, readDevToolsActivePort, websocketTransport } from './cdp'

export { CHROME_INSPECT_URL }

/** Possible locations of Google Chrome (stable version) per platform. */
export function chromeCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (platform === 'darwin')
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((x): x is string => !!x)
    return roots.map((r) => join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome']
}

/** Path to Google Chrome (only for "My Chrome") or null. LEITSTAND_CHROME_PATH overrides (for tests). */
export function findChrome(exists: (p: string) => boolean = existsSync): string | null {
  const override = process.env.LEITSTAND_CHROME_PATH
  if (override) return exists(override) ? override : null
  return chromeCandidates().find((p) => exists(p)) ?? null
}

/** Standard-Profilordner von Chrome (dort legt Chrome DevToolsActivePort ab). */
export function defaultChromeProfileDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data')
  return join(home, '.config', 'google-chrome')
}

/** Test Chrome processes started by Alraune: always killed when the process ends. */
const launched = new Set<ChildProcess>()
let exitHook = false

function track(proc: ChildProcess): void {
  launched.add(proc)
  proc.once('exit', () => launched.delete(proc))
  if (exitHook) return
  exitHook = true
  // will-quit doesn't wait for the clean Browser.close – only the synchronous kill is left here
  process.once('exit', killLaunchedChromes)
}

/** Kills all still-running test Chrome processes started from here (synchronously). */
export function killLaunchedChromes(): void {
  for (const p of launched) if (p.exitCode === null && p.signalCode === null) p.kill()
  launched.clear()
}

/** Number of running test Chrome processes started from here (tests). */
export function launchedChromeCount(): number {
  return [...launched].filter((p) => p.exitCode === null && p.signalCode === null).length
}

/** Message when "My Chrome" cannot get a connection. */
export function userChromeHelp(reason: 'no-port' | 'refused' | 'timeout'): string {
  const steps =
    `How to fix it: open ${CHROME_INSPECT_URL} in Chrome and turn on "Remote debugging" ` +
    '(Chrome 144 or newer). Chrome asks on every new connection whether it is allowed; allow it there. ' +
    `Without these prompts: load the ${PRODUCT_NAME} Chrome extension (Settings, Permissions › Browser for tests › Chrome extension). ` +
    `Alternatively choose "Built-in" or "Chrome with ${PRODUCT_NAME} profile" in Settings under Permissions › Browser for tests.`
  if (reason === 'timeout')
    return `Chrome did not allow the connection (no consent in the Chrome dialog within the waiting time). ${steps} Do not retry on your own; ask the user instead.`
  if (reason === 'refused')
    return `No connection to the user's Chrome: Chrome is not running, or remote control is off or was refused. ${steps} Do not retry on your own; ask the user instead.`
  return `No connection to the user's Chrome: Chrome is not running or "Remote debugging" is not turned on. ${steps} Do not retry on your own; ask the user instead.`
}

/** Launch arguments for the test Chrome with its own profile (without --use-mock-keychain, see chrome-for-testing.ts). */
export function profileChromeArgs(profileDir: string): string[] {
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    // no empty start window: Alraune opens a separate window per thread (you can also sign in there)
    '--no-startup-window',
    // Screenshots and scripts also in background windows
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'
  ]
}

export interface LaunchedChrome {
  conn: CdpConnection
  proc: ChildProcess
}

/**
 * Starts the test Chrome with its own profile and connects via the pipe. If the same profile is already running (without a connection to us),
 * Chrome hands the start over to the running instance and exits right away – then there is a clear message.
 */
export async function launchProfileChrome(chromePath: string, profileDir: string, extraArgs: string[] = [], timeoutMs = 20_000): Promise<LaunchedChrome> {
  mkdirSync(profileDir, { recursive: true })
  const proc = spawn(chromePath, [...profileChromeArgs(profileDir), ...extraArgs], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    detached: false
  })
  track(proc)
  const toChrome = proc.stdio[3] as Writable
  const fromChrome = proc.stdio[4] as Readable
  const conn = new CdpConnection(pipeTransport(toChrome, fromChrome))
  const exited = new Promise<never>((_, reject) => {
    proc.once('exit', () =>
      reject(
        new Error(
          `Chrome with the ${PRODUCT_NAME} profile quit right away. Usually it is already running in another window without a connection to ${PRODUCT_NAME}; close that Chrome window and try again.`
        )
      )
    )
    proc.once('error', (err) => reject(new Error(`Chrome could not be started: ${err.message}`)))
  })
  try {
    await Promise.race([conn.send('Browser.getVersion', {}, undefined, timeoutMs), exited])
  } catch (err) {
    conn.close()
    if (proc.exitCode === null) proc.kill()
    throw err
  }
  exited.catch(() => {})
  return { conn, proc }
}

/** Connects to the user's running Chrome (Chrome 144+: chrome://inspect/#remote-debugging). */
export async function connectUserChrome(profileDir = defaultChromeProfileDir(), timeoutMs = 60_000): Promise<CdpConnection> {
  const port = readDevToolsActivePort(profileDir)
  if (!port) throw new Error(userChromeHelp('no-port'))
  let transport
  try {
    transport = await websocketTransport(`ws://127.0.0.1:${port.port}${port.path}`, timeoutMs)
  } catch (err) {
    throw new Error(userChromeHelp(err instanceof Error && err.message === 'timeout' ? 'timeout' : 'refused'))
  }
  const conn = new CdpConnection(transport)
  try {
    await conn.send('Browser.getVersion', {}, undefined, timeoutMs)
  } catch {
    conn.close()
    throw new Error(userChromeHelp('timeout'))
  }
  return conn
}
