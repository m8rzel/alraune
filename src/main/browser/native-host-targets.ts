// Wo Chromium-Browser das Host-Manifest von Native Messaging suchen, je Betriebssystem. Ohne Electron, damit testbar.
// macOS/Linux: eine Datei <Ordner>/work.alraune.bridge.json je Browser. Windows: ein Registry-Schlüssel unter HKCU, dessen
// Standardwert auf eine Manifest-Datei zeigt (die liegt dann im Datenordner).
// Quellen: developer.chrome.com/docs/extensions/develop/concepts/native-messaging (Chrome, Chromium), Edge-Doku
// (learn.microsoft.com, „Native messaging“); Brave, Vivaldi und Arc folgen dem Chromium-Muster mit eigenem Profilordner.
import { join } from 'node:path'
import { NATIVE_HOST_NAME } from '@shared/extension-bridge'

export type HostPlatform = 'darwin' | 'linux' | 'win32'

export interface BrowserHostTarget {
  /** kurzer Schlüssel, z. B. chrome, edge-beta */
  id: string
  /** Name für die Oberfläche */
  label: string
  /** macOS/Linux: NativeMessagingHosts-Ordner */
  dir?: string
  /** Windows: Registry-Schlüssel (ohne Wert), dessen Standardwert der Manifest-Pfad ist */
  registryKey?: string
}

/** [id, Name, Ordner unter ~/Library/Application Support, Ordner unter ~/.config] – null = gibt es dort nicht */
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
 * Windows: Chrome (alle Kanäle), Brave, Vivaldi und Arc lesen den Google-Schlüssel, Edge und Chromium eigene.
 * HKCU genügt (nur dieser Nutzer, keine Adminrechte).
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

/** Argumente für `reg.exe`: Standardwert eines Schlüssels setzen. */
export function regAddArgs(key: string, manifestPath: string): string[] {
  return ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']
}
