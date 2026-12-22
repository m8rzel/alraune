// Our own test Chrome for "Chrome with Alraune profile": Chrome for Testing (CfT) from Google's official downloads,
// stored in Alraune's data folder. Without Electron, so it is testable.
//
// Why not the installed Google Chrome: if you start /Applications/Google Chrome.app with its own --user-data-dir,
// macOS treats it as the same program. A click on Chrome in the Dock then brings this instance to the front, and the user
// no longer sees their profiles. CfT is a separate program ("Google Chrome for Testing", bundle ID
// com.google.chrome.for.testing) with its own Dock icon.
//
// Keychain (macOS): CfT stores passwords and cookies encrypted with its own entry "Chromium Safe Storage"
// – not with Google Chrome's "Chrome Safe Storage". No --use-mock-keychain: the profile is persistent, sign-ins
// should stay stored securely (with the mock keychain they would sit on disk with a fixed key).
//
// Verification: the index file comes via HTTPS from googlechromelabs.github.io, the archive only from
// storage.googleapis.com/chrome-for-testing-public/. The storage reports MD5 and CRC32C of the object (x-goog-hash);
// MD5 is checked – if the value is missing or differs, nothing is installed. There is no vendor signature:
// CfT's macOS packages are only ad-hoc signed (checked with codesign -dv, TeamIdentifier missing).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestChromeStatus } from '@shared/browser-engine'
import { t } from '@shared/i18n'

export const CFT_INDEX_URL = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json'
export const CFT_DOWNLOAD_PREFIX = 'https://storage.googleapis.com/chrome-for-testing-public/'

/** The download may stall this long without new data. */
const STALL_MS = 30_000

export type CftPlatform = 'mac-arm64' | 'mac-x64' | 'win64' | 'win32' | 'linux64'

/** CfT platform ID or null (not offered, e.g. Linux on ARM). */
export function cftPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): CftPlatform | null {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
  if (platform === 'win32') return arch === 'ia32' ? 'win32' : 'win64'
  if (platform === 'linux' && arch === 'x64') return 'linux64'
  return null
}

/** Path to the program inside the extracted archive. */
export function cftExecutableRelPath(p: CftPlatform): string {
  if (p === 'mac-arm64' || p === 'mac-x64') return join(`chrome-${p}`, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
  if (p === 'win64' || p === 'win32') return join(`chrome-${p}`, 'chrome.exe')
  return join('chrome-linux64', 'chrome')
}

/** Stable version and download address from the index file; throws on unexpected content or a foreign address. */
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

/** MD5 (base64) from x-goog-hash: "crc32c=…, md5=…" (also as several header lines, joined with a comma by fetch). */
export function md5FromGoogHash(header: string | null | undefined): string | null {
  if (!header) return null
  for (const part of header.split(',')) {
    const m = /^\s*md5=([A-Za-z0-9+/=]+)\s*$/.exec(part)
    if (m) return m[1]
  }
  return null
}

/** Extracts a ZIP. macOS: ditto (keeps app bundles including signature and permissions), otherwise unzip or tar (Windows 10+). */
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
  /** relative to the root folder */
  executable: string
}

export interface TestChromeInstallerOptions {
  /** Dedicated folder in the data folder, e.g. <userData>/chrome-for-testing */
  rootDir: string
  platform?: CftPlatform | null
  indexUrl?: string
  allowedPrefix?: string
  fetch?: typeof fetch
  extract?: (zip: string, dest: string) => Promise<void>
  /** On every status change (progress at most about every 1 %) */
  onChange?: (s: TestChromeStatus) => void
}

/** Downloads and manages the test Chrome. ensure() downloads only if it is missing; concurrent calls share one download. */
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

  /** Program path if installed; otherwise null. Downloads nothing. */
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

      // Don't follow redirects (the prefix applies to the actual source); abort if the data stream stalls for 30 s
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

      // Extract into a temporary folder and only then rename: never a half-extracted program as "done"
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
      // Clean up older versions in this dedicated folder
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
