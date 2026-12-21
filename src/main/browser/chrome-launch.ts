// Google Chrome finden, mit eigenem Profil starten (Pipe) oder mit dem laufenden Chrome des Nutzers verbinden.
// Ohne Electron, damit testbar. Die Fehlermeldungen gehen so an die Threads (und damit an den Nutzer) weiter.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { PRODUCT_NAME } from '@shared/brand'
import { CHROME_INSPECT_URL } from '@shared/browser-engine'
import { CdpConnection, pipeTransport, readDevToolsActivePort, websocketTransport } from './cdp'

export { CHROME_INSPECT_URL }

/** Mögliche Orte von Google Chrome (stabile Version) je Plattform. */
export function chromeCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (platform === 'darwin')
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((x): x is string => !!x)
    return roots.map((r) => join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome']
}

/** Pfad zu Google Chrome oder null. LEITSTAND_CHROME_PATH überschreibt (für Tests). */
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

export const CHROME_NOT_INSTALLED =
  'Google Chrome ist auf diesem Rechner nicht installiert. In den Einstellungen unter Rechte › Browser für Tests „Eingebaut“ wählen oder Chrome installieren.'

/** Meldung, wenn „Mein Chrome“ keine Verbindung bekommt. */
export function userChromeHelp(reason: 'no-port' | 'refused' | 'timeout'): string {
  const steps =
    `So geht es: In Chrome die Adresse ${CHROME_INSPECT_URL} öffnen und „Remote debugging“ einschalten ` +
    '(Chrome 144 oder neuer). Beim ersten Zugriff fragt Chrome, ob die Verbindung erlaubt ist – dort zustimmen. ' +
    `Alternativ in den Einstellungen unter Rechte › Browser für Tests „Eingebaut“ oder „Chrome mit ${PRODUCT_NAME}-Profil“ wählen.`
  if (reason === 'timeout')
    return `Chrome hat die Verbindung nicht freigegeben (keine Zustimmung im Chrome-Dialog innerhalb der Wartezeit). ${steps} Nicht selbst erneut versuchen, sondern den Nutzer bitten.`
  if (reason === 'refused')
    return `Keine Verbindung zu deinem Chrome: Chrome läuft nicht oder die Fernsteuerung ist aus bzw. wurde abgelehnt. ${steps} Nicht selbst erneut versuchen, sondern den Nutzer bitten.`
  return `Keine Verbindung zu deinem Chrome: Chrome läuft nicht oder „Remote debugging“ ist nicht eingeschaltet. ${steps} Nicht selbst erneut versuchen, sondern den Nutzer bitten.`
}

/** Startargumente für Chrome mit eigenem Profil. */
export function profileChromeArgs(profileDir: string): string[] {
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    // kein leeres Startfenster: Alraune öffnet je Thread ein eigenes Fenster (dort kann man sich auch anmelden)
    '--no-startup-window',
    // Bildschirmfotos und Skripte auch in Fenstern im Hintergrund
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
 * Startet Chrome mit eigenem Profil und verbindet über die Pipe. Läuft dasselbe Profil schon (ohne Verbindung zu uns),
 * reicht Chrome den Start an die laufende Instanz weiter und beendet sich gleich – dann gibt es eine klare Meldung.
 */
export async function launchProfileChrome(chromePath: string, profileDir: string, extraArgs: string[] = [], timeoutMs = 20_000): Promise<LaunchedChrome> {
  mkdirSync(profileDir, { recursive: true })
  const proc = spawn(chromePath, [...profileChromeArgs(profileDir), ...extraArgs], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    detached: false
  })
  const toChrome = proc.stdio[3] as Writable
  const fromChrome = proc.stdio[4] as Readable
  const conn = new CdpConnection(pipeTransport(toChrome, fromChrome))
  const exited = new Promise<never>((_, reject) => {
    proc.once('exit', () =>
      reject(
        new Error(
          `Chrome mit dem ${PRODUCT_NAME}-Profil hat sich gleich wieder beendet. Meist läuft es schon in einem anderen Fenster ohne Verbindung zu ${PRODUCT_NAME} – dieses Chrome-Fenster schließen und erneut versuchen.`
        )
      )
    )
    proc.once('error', (err) => reject(new Error(`Chrome ließ sich nicht starten: ${err.message}`)))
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

/** Verbindet mit dem laufenden Chrome des Nutzers (Chrome 144+: chrome://inspect/#remote-debugging). */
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
