// Local speech model for dictation: NVIDIA Parakeet TDT 0.6B v3 (CC BY 4.0, 25 European languages, recognizes the language
// itself), converted for sherpa-onnx. Not part of the app because of its size; downloaded once on request into the data folder.
// Verification: fixed SHA-256 of exactly this archive. Without Electron, so it is testable.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DictationModelStatus } from '@shared/api/dictation'
import { t } from '@shared/i18n'

export interface ModelSource {
  /** Also the name of the folder inside the archive. */
  name: string
  url: string
  bytes: number
  sha256: string
}

export const PARAKEET: ModelSource = {
  name: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2',
  bytes: 488_251_891,
  sha256: 'a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1'
}

export const MODEL_FILES = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'bpe.vocab']

/** The download may stall this long without new data. */
const STALL_MS = 30_000

/** Extracts only the model files (tar on macOS reads bzip2 itself). */
function extract(archive: string, dest: string, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('tar', ['-xjf', archive, '-C', dest, ...MODEL_FILES.map((f) => `${name}/${f}`)], { stdio: 'ignore' })
    p.once('error', reject)
    p.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(t('Unpacking failed ({command}, code {code}).', { command: 'tar', code: String(code) })))))
  })
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export interface DictationModelOptions {
  /** Own folder in the data folder */
  rootDir: string
  source?: ModelSource
  fetch?: typeof fetch
}

export class DictationModel {
  private progress = 0
  private error: string | null = null
  private running: Promise<void> | null = null
  private abort: AbortController | null = null
  private readonly source: ModelSource

  constructor(private readonly o: DictationModelOptions) {
    this.source = o.source ?? PARAKEET
  }

  /** Folder with the model files, or null if it is not (completely) there. */
  dir(): string | null {
    const d = join(this.o.rootDir, this.source.name)
    return MODEL_FILES.every((f) => existsSync(join(d, f))) ? d : null
  }

  status(): DictationModelStatus {
    if (this.running) return { state: 'downloading', progress: this.progress }
    if (this.dir()) return { state: 'ready' }
    return this.error ? { state: 'error', error: this.error } : { state: 'missing' }
  }

  /** Downloads the model if it is missing; concurrent calls share one download. */
  install(): Promise<void> {
    if (this.dir()) return Promise.resolve()
    this.running ??= this.download().finally(() => {
      this.running = null
    })
    return this.running
  }

  /** Deletes the model and cancels a running download. */
  async remove(): Promise<void> {
    this.abort?.abort()
    await this.running?.catch(() => undefined)
    this.error = null
    rmSync(this.o.rootDir, { recursive: true, force: true })
  }

  private async download(): Promise<void> {
    const { name, url, bytes, sha256 } = this.source
    const root = this.o.rootDir
    const archive = join(root, `${name}.part`)
    const tmp = join(root, `${name}.tmp`)
    this.progress = 0
    this.error = null
    const abort = (this.abort = new AbortController())
    let stalled = false
    const watch = (): NodeJS.Timeout =>
      setTimeout(() => {
        stalled = true
        abort.abort()
      }, STALL_MS)
    let stall = watch()
    try {
      mkdirSync(root, { recursive: true })
      const res = await (this.o.fetch ?? fetch)(url, { signal: abort.signal })
      if (!res.ok || !res.body) throw new Error(t('Download failed (HTTP {status}).', { status: String(res.status) }))
      let got = 0
      const count = new Transform({
        transform: (chunk: Buffer, _enc, done) => {
          clearTimeout(stall)
          stall = watch()
          got += chunk.length
          this.progress = Math.min(1, got / bytes)
          // Never more than the known size, whatever the server sends
          done(got > bytes ? new Error(t('Download checksum doesn’t match. Not installed.')) : null, chunk)
        }
      })
      await pipeline(Readable.fromWeb(res.body as never), count, createWriteStream(archive), { signal: abort.signal })
      clearTimeout(stall)
      if (got !== bytes) throw new Error(t('Download incomplete.'))
      if ((await sha256Of(archive)) !== sha256) throw new Error(t('Download checksum doesn’t match. Not installed.'))
      // Extract into a temporary folder and only then rename: never a half-extracted model as "ready"
      rmSync(tmp, { recursive: true, force: true })
      mkdirSync(tmp, { recursive: true })
      await extract(archive, tmp, name)
      if (abort.signal.aborted) throw new Error(t('Download canceled.'))
      rmSync(join(root, name), { recursive: true, force: true })
      renameSync(join(tmp, name), join(root, name))
    } catch (err) {
      this.error = stalled ? t('The download stalled for too long.') : err instanceof Error ? err.message : String(err)
      throw new Error(this.error)
    } finally {
      clearTimeout(stall)
      this.abort = null
      rmSync(archive, { force: true })
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}
