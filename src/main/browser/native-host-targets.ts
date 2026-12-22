// Where Chromium browsers look for the native messaging host manifest, per operating system. Without Electron, so it is testable.
// macOS/Linux: one file <folder>/work.alraune.bridge.json per browser. Windows: a registry key under HKCU whose
// default value points to a manifest file (which then lives in the data folder).
// Sources: developer.chrome.com/docs/extensions/develop/concepts/native-messaging (Chrome, Chromium), Edge docs
// (learn.microsoft.com, "Native messaging"); Brave, Vivaldi and Arc follow the Chromium pattern with their own profile folder.
import { join } from 'node:path'
import { NATIVE_HOST_NAME } from '@shared/extension-bridge'

export type HostPlatform = 'darwin' | 'linux' | 'win32'

export interface BrowserHostTarget {
  /** short key, e.g. chrome, edge-beta */
  id: string
  /** Name for the UI */
  label: string
  /** macOS/Linux: NativeMessagingHosts-Ordner */
  dir?: string
  /** Windows: registry key (without value) whose default value is the manifest path */
  registryKey?: string
}

/** [id, name, folder under ~/Library/Application Support, folder under ~/.config] – null = doesn't exist there */
const UNIX_BROWSERS: [string, string, string | null, string | null][] = [
  ['chrome', 'Google Chrome', 'Google/Chrome', 'google-chrome'],
  ['chrome-beta', 'Chrome Beta', 'Google/Chrome Beta', 'google-chrome-beta'],
  ['chrome-dev', 'Chrome Dev', 'Google/Chrome Dev', 'google-chrome-unstable'],
  ['chrome-canary', 'Chrome Canary', 'Google/Chrome Canary', null],
  ['chromium', 'Chromium', 'Chromium', 'chromium'],
  ['edge', 'Microsoft Edge', 'Microsoft Edge', 'microsoft-edge'],
  ['edge-beta', 'Edge Beta', 'Microsoft Edge Beta', 'microsoft-edge-beta'],
  ['edge-dev', 'Edge Dev', 'Microsoft Edge Dev', 'microsoft-edge-dev'],
  ['edge-canary', 'Edge Canary', 'Microsoft Edge Canary', null],
  ['brave', 'Brave', 'BraveSoftware/Brave-Browser', 'BraveSoftware/Brave-Browser'],
  ['vivaldi', 'Vivaldi', 'Vivaldi', 'vivaldi'],
  ['arc', 'Arc', 'Arc/User Data', null]
]

/**
 * Windows: Chrome (all channels), Brave, Vivaldi and Arc read the Google key, Edge and Chromium their own.
 * HKCU is enough (only this user, no admin rights).
 */
const WIN_KEYS: [string, string, string][] = [
  ['chrome', 'Chrome, Brave, Vivaldi, Arc', 'Software\\Google\\Chrome\\NativeMessagingHosts'],
  ['chromium', 'Chromium', 'Software\\Chromium\\NativeMessagingHosts'],
  ['edge', 'Microsoft Edge', 'Software\\Microsoft\\Edge\\NativeMessagingHosts']
]

export function browserHostTargets(platform: HostPlatform, home: string): BrowserHostTarget[] {
  if (platform === 'win32') return WIN_KEYS.map(([id, label, key]) => ({ id, label, registryKey: `HKCU\\${key}\\${NATIVE_HOST_NAME}` }))
  const out: BrowserHostTarget[] = []
  for (const [id, label, mac, linux] of UNIX_BROWSERS) {
    const rel = platform === 'darwin' ? mac : linux
    if (!rel) continue
    const base = platform === 'darwin' ? join(home, 'Library', 'Application Support') : join(home, '.config')
    out.push({ id, label, dir: join(base, ...rel.split('/'), 'NativeMessagingHosts') })
  }
  return out
}

/** Arguments for `reg.exe`: set the default value of a key. */
export function regAddArgs(key: string, manifestPath: string): string[] {
  return ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']
}
