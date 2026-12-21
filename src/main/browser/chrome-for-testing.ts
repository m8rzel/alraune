// Eigenes Test-Chrome für „Chrome mit Alraune-Profil“: Chrome for Testing (CfT) aus den offiziellen Downloads von Google,
// abgelegt im Datenordner von Alraune. Ohne Electron, damit testbar.
//
// Warum nicht das installierte Google Chrome: Startet man /Applications/Google Chrome.app mit eigenem --user-data-dir,
// ist das für macOS dasselbe Programm. Ein Klick auf Chrome im Dock holt dann diese Instanz nach vorn, und der Nutzer
// sieht seine Profile nicht mehr. CfT ist ein eigenes Programm („Google Chrome for Testing“, Bundle-ID
// com.google.chrome.for.testing) mit eigenem Dock-Symbol.
//
// Schlüsselbund (macOS): CfT legt Passwörter und Cookies verschlüsselt mit einem eigenen Eintrag „Chromium Safe Storage“
// ab – nicht mit „Chrome Safe Storage“ von Google Chrome. Kein --use-mock-keychain: das Profil ist dauerhaft, Anmeldungen
// sollen sicher gespeichert bleiben (mit dem Ersatz-Schlüsselbund lägen sie mit einem festen Schlüssel auf der Platte).
//
// Prüfung: Die Index-Datei kommt per HTTPS von googlechromelabs.github.io, das Archiv nur von
// storage.googleapis.com/chrome-for-testing-public/. Der Speicher meldet MD5 und CRC32C des Objekts (x-goog-hash);
// geprüft wird MD5 – fehlt der Wert oder weicht er ab, wird nichts installiert. Eine Herstellersignatur gibt es nicht:
// die macOS-Pakete von CfT sind nur ad hoc signiert (geprüft mit codesign -dv, TeamIdentifier fehlt).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestChromeStatus } from '@shared/browser-engine'
import { t } from '@shared/i18n'

export const CFT_INDEX_URL = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json'
export const CFT_DOWNLOAD_PREFIX = 'https://storage.googleapis.com/chrome-for-testing-public/'

/** So lange darf der Download ohne neue Daten stehen. */
const STALL_MS = 30_000

export type CftPlatform = 'mac-arm64' | 'mac-x64' | 'win64' | 'win32' | 'linux64'

/** CfT-Plattformkennung oder null (nicht angeboten, z. B. Linux auf ARM). */
export function cftPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): CftPlatform | null {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
  if (platform === 'win32') return arch === 'ia32' ? 'win32' : 'win64'
  if (platform === 'linux' && arch === 'x64') return 'linux64'
  return null
}

/** Pfad zum Programm innerhalb des entpackten Archivs. */
export function cftExecutableRelPath(p: CftPlatform): string {
  if (p === 'mac-arm64' || p === 'mac-x64') return join(`chrome-${p}`, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
  if (p === 'win64' || p === 'win32') return join(`chrome-${p}`, 'chrome.exe')
  return join('chrome-linux64', 'chrome')
}

/** Stabile Version und Download-Adresse aus der Index-Datei; wirft bei unerwartetem Inhalt oder fremder Adresse. */
export function pickCftDownload(index: unknown, p: CftPlatform, allowedPrefix = CFT_DOWNLOAD_PREFIX): { version: string; url: string } {
  const stable = (index as any)?.channels?.Stable
  const version = stable?.version
  const list = stable?.downloads?.chrome
  if (typeof version !== 'string' || !/^\d+(\.\d+){3}$/.test(version) || !Array.isArray(list)) throw new Error(t('The Chrome for Testing version list has an unexpected format.'))
  const hit = list.find((d: any) => d?.platform === p)
  if (!hit || typeof hit.url !== 'string') throw new Error(t('Chrome for Testing isn’t available for this platform ({platform}).', { platform: p }))
  if (!hit.url.startsWith(allowedPrefix)) throw new Error(t('The Chrome for Testing download address doesn’t point to the official storage. Canceled.'))
  return { version, url: hit.url }
}

/** MD5 (base64) aus x-goog-hash: „crc32c=…, md5=…“ (auch als mehrere Kopfzeilen, von fetch mit Komma verbunden). */
export function md5FromGoogHash(header: string | null | undefined): string | null {
  if (!header) return null
  for (const part of header.split(',')) {
    const m = /^\s*md5=([A-Za-z0-9+/=]+)\s*$/.exec(part)
    if (m) return m[1]
  }
  return null
}

/** Entpackt ein ZIP. macOS: ditto (erhält Programmpakete samt Signatur und Rechten), sonst unzip bzw. tar (Windows 10+). */
export function extractZip(zip: string, dest: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const [cmd, args] =
    platform === 'darwin' ? ['ditto', ['-x', '-k', zip, dest]] : platform === 'win32' ? ['tar', ['-xf', zip, '-C', dest]] : ['unzip', ['-q', '-o', zip, '-d', dest]]
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'ignore' })
    p.once('error', (err) => reject(new Error(t('Can’t unpack ({command}): {error}', { command: cmd, error: err.message }))))
    p.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(t('Unpacking failed ({command}, code {code}).', { command: cmd, code })))))
  })
}

interface Installed {
  version: string
  /** relativ zum Wurzelordner */
  executable: string
}

export interface TestChromeInstallerOptions {
  /** Eigener Ordner im Datenordner, z. B. <userData>/chrome-for-testing */
  rootDir: string
  platform?: CftPlatform | null
  indexUrl?: string
  allowedPrefix?: string
  fetch?: typeof fetch
  extract?: (zip: string, dest: string) => Promise<void>
  /** Bei jeder Statusänderung (Fortschritt höchstens etwa alle 1 %) */
  onChange?: (s: TestChromeStatus) => void
}

/** Lädt und verwaltet das Test-Chrome. ensure() lädt nur, wenn es fehlt; gleichzeitige Aufrufe teilen einen Download. */
export class TestChromeInstaller {
  private st: TestChromeStatus
  private running: Promise<string> | null = null
  private readonly platform: CftPlatform | null

  constructor(private o: TestChromeInstallerOptions) {
    this.platform = o.platform === undefined ? cftPlatform() : o.platform
    const inst = this.readInstalled()
    this.st = !this.platform ? { state: 'unsupported' } : inst ? { state: 'ready', version: inst.version } : { state: 'missing' }
  }

  status(): TestChromeStatus {
    return { ...this.st }
  }

  /** Programmpfad, wenn installiert; sonst null. Lädt nichts. */
  installedPath(): string | null {
    const inst = this.readInstalled()
    return inst ? join(this.o.rootDir, inst.executable) : null
  }

  ensure(): Promise<string> {
    const have = this.installedPath()
    if (have) return Promise.resolve(have)
    if (!this.platform) return Promise.reject(new Error(t('Chrome for Testing isn’t available for this platform. Choose “Built-in” in Settings.')))
    if (!this.running)
      this.running = this.install(this.platform).finally(() => {
        this.running = null
      })
    return this.running
  }

  private set(s: TestChromeStatus): void {
    this.st = s
    try {
      this.o.onChange?.(this.status())
    } catch {
      /* Anzeige egal */
    }
  }

  private readInstalled(): Installed | null {
    try {
      const raw = JSON.parse(readFileSync(join(this.o.rootDir, 'installed.json'), 'utf8')) as Installed
      if (typeof raw.version !== 'string' || typeof raw.executable !== 'string') return null
      return existsSync(join(this.o.rootDir, raw.executable)) ? raw : null
    } catch {
      return null
    }
  }

  private async install(p: CftPlatform): Promise<string> {
    const f = this.o.fetch ?? fetch
    const root = this.o.rootDir
    let version: string | undefined
    try {
      mkdirSync(root, { recursive: true })
      this.set({ state: 'downloading', progress: 0 })
      const idx = await f(this.o.indexUrl ?? CFT_INDEX_URL, { signal: AbortSignal.timeout(STALL_MS) })
      if (!idx.ok) throw new Error(t('Version list not reachable (HTTP {status}).', { status: idx.status }))
      const pick = pickCftDownload(await idx.json(), p, this.o.allowedPrefix ?? CFT_DOWNLOAD_PREFIX)
      version = pick.version
      this.set({ state: 'downloading', version, progress: 0 })

      // Weiterleitungen nicht folgen (das Präfix gilt für die tatsächliche Quelle); steht der Datenstrom 30 s, abbrechen
      const abort = new AbortController()
      let stall = setTimeout(() => abort.abort(), STALL_MS)
      const res = await f(pick.url, { redirect: 'error', signal: abort.signal })
      const expectedMd5 = md5FromGoogHash(res.headers.get('x-goog-hash'))
      if (!res.ok || !res.body || !expectedMd5) {
        clearTimeout(stall)
        abort.abort()
        throw new Error(
          !res.ok || !res.body ? t('Download failed (HTTP {status}).', { status: res.status }) : t('The download server didn’t provide a checksum. Not installed for security reasons.')
        )
      }
      const total = Number(res.headers.get('content-length')) || 0

      const zip = join(root, `${version}.zip.part`)
      const hash = createHash('md5')
      const out = createWriteStream(zip)
      let writeError: Error | null = null
      const outDone = new Promise<void>((resolve, reject) => {
        out.once('finish', () => resolve())
        out.once('error', (err) => {
          writeError = err
          reject(err)
        })
      })
      outDone.catch(() => {})
      let got = 0
      let shown = 0
      const reader = (res.body as ReadableStream<Uint8Array>).getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          clearTimeout(stall)
          stall = setTimeout(() => abort.abort(), STALL_MS)
          if (done) break
          if (writeError) throw writeError
          hash.update(value)
          got += value.byteLength
          if (!out.write(value)) await Promise.race([new Promise<void>((r) => out.once('drain', () => r())), outDone])
          if (total && got / total - shown >= 0.01) {
            shown = got / total
            this.set({ state: 'downloading', version, progress: Math.min(1, shown) })
          }
        }
      } finally {
        clearTimeout(stall)
        abort.abort()
        out.end()
        await outDone
      }
      if (total && got !== total) throw new Error(t('Download incomplete.'))
      if (hash.digest('base64') !== expectedMd5) {
        rmSync(zip, { force: true })
        throw new Error(t('Download checksum doesn’t match. Not installed.'))
      }

      // In einen Zwischenordner entpacken und erst dann umbenennen: nie ein halb entpacktes Programm als „fertig“
      const tmp = join(root, `${version}.tmp`)
      const dest = join(root, version)
      rmSync(tmp, { recursive: true, force: true })
      mkdirSync(tmp, { recursive: true })
      await (this.o.extract ?? extractZip)(zip, tmp)
      const rel = cftExecutableRelPath(p)
      if (!existsSync(join(tmp, rel))) throw new Error(t('The Chrome app is missing from the archive.'))
      rmSync(dest, { recursive: true, force: true })
      renameSync(tmp, dest)
      rmSync(zip, { force: true })
      const installed: Installed = { version, executable: join(version, rel) }
      writeFileSync(join(root, 'installed.json'), JSON.stringify(installed, null, 2))
      // Ältere Versionen in diesem eigenen Ordner aufräumen
      for (const name of readdirSync(root)) if (name !== version && name !== 'installed.json' && /^\d+(\.\d+){3}/.test(name)) rmSync(join(root, name), { recursive: true, force: true })
      this.set({ state: 'ready', version })
      return join(root, installed.executable)
    } catch (err) {
      const msg = err instanceof Error && err.name === 'AbortError' ? t('The download stalled for too long.') : err instanceof Error ? err.message : String(err)
      if (version) {
        rmSync(join(root, `${version}.tmp`), { recursive: true, force: true })
        rmSync(join(root, `${version}.zip.part`), { force: true })
      }
      this.set({ state: 'error', ...(version ? { version } : {}), error: msg })
      throw new Error(t('Couldn’t download the test Chrome (Chrome for Testing): {error}', { error: msg }))
    }
  }
}
