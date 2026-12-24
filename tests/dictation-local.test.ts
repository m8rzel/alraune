// Dictation with the local model: cutting, session, download (without the real model and without a microphone).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DictationEvent } from '@shared/api/dictation'
import { DictationController } from '../src/main/dictation/controller'
import { LocalSession } from '../src/main/dictation/local-session'
import { DictationModel, MODEL_FILES, type ModelSource } from '../src/main/dictation/model'
import { SAMPLE_RATE, findCut, hasSpeech } from '../src/main/dictation/segmenter'

/** Tone with silence from..to (seconds). */
function audio(seconds: number, pauses: [number, number][] = []): Float32Array {
  const a = new Float32Array(seconds * SAMPLE_RATE)
  for (let i = 0; i < a.length; i++) {
    const s = i / SAMPLE_RATE
    if (!pauses.some(([from, to]) => s >= from && s < to)) a[i] = 0.2 * Math.sin(i * 0.2)
  }
  return a
}
const pcm = (a: Float32Array): Buffer => Buffer.from(Int16Array.from(a, (v) => Math.round(v * 32767)).buffer)

describe('findCut', () => {
  it('keeps short dictations whole, even with pauses', () => {
    expect(findCut(audio(13, [[7, 9]]))).toBeNull()
  })
  it('cuts long ones in the middle of the pause', () => {
    const cut = findCut(audio(16, [[9, 9.6]]))! / SAMPLE_RATE
    expect(cut).toBeGreaterThan(9)
    expect(cut).toBeLessThan(9.6)
  })
  it('waits without a pause and cuts at the limit anyway', () => {
    expect(findCut(audio(20))).toBeNull()
    expect(findCut(audio(26))).not.toBeNull()
  })
  it('recognizes silence', () => {
    expect(hasSpeech(new Float32Array(SAMPLE_RATE))).toBe(false)
    expect(hasSpeech(audio(1))).toBe(true)
  })
})

describe('LocalSession', () => {
  it('recognizes every sample exactly once in the final text and never two at a time', async () => {
    let active = 0
    let seconds = 0
    const s = new LocalSession(() => undefined)
    const all = audio(40, [[8, 8.5], [20, 20.5], [31, 31.5]])
    s.push(pcm(all.subarray(0, 5 * SAMPLE_RATE))) // before the model is loaded
    const pieces: number[] = []
    s.ready(async (x) => {
      expect(++active).toBe(1)
      await new Promise((r) => setTimeout(r, 1))
      active--
      seconds = x.length / SAMPLE_RATE
      pieces.push(seconds)
      return `<${x.length}>`
    })
    for (let i = 5; i < 40; i++) {
      s.push(pcm(all.subarray(i * SAMPLE_RATE, (i + 1) * SAMPLE_RATE)))
      await new Promise((r) => setTimeout(r, 2))
    }
    const text = await s.finish()
    const total = [...text.matchAll(/<(\d+)>/g)].reduce((n, m) => n + Number(m[1]), 0)
    expect(total).toBe(all.length)
    expect(Math.max(...pieces)).toBeLessThanOrEqual(27)
  })
  it('sends nothing for silence', async () => {
    const got: string[] = []
    const s = new LocalSession((x) => got.push(x))
    s.ready(async () => 'invented')
    s.push(pcm(new Float32Array(3 * SAMPLE_RATE)))
    expect(await s.finish()).toBe('')
    expect(got).toEqual([])
  })
  it('reports an error of the recognizer at the end', async () => {
    const s = new LocalSession(() => undefined)
    s.ready(() => Promise.reject(new Error('broken')))
    s.push(pcm(audio(1)))
    await expect(s.finish()).rejects.toThrow('broken')
  })
})

it('whole texts replace each other in the controller and are corrected', async () => {
  const events: DictationEvent[] = []
  const lines = ['Die Backenversionierung ist fertig.', 'Nein.'].map((text) => JSON.stringify({ type: 'partial', text, whole: true }))
  const script = `${lines.map((l) => `console.log(${JSON.stringify(l)})`).join(';')};console.log('{"type":"final","text":"Nein, Cloud Code.","whole":true}')`
  await new Promise<void>((done) => {
    const c = new DictationController({
      command: () => ({ cmd: process.execPath, args: ['-e', script], env: { ELECTRON_RUN_AS_NODE: '1' } }),
      onEvent: (_id, e) => (e.kind === 'end' ? done() : void events.push(e))
    })
    c.start()
  })
  expect(events).toEqual([
    { kind: 'partial', text: 'Die Backend-Versionierung ist fertig.' },
    { kind: 'partial', text: 'Nein.' },
    { kind: 'final', text: 'Nein, Claude Code.' }
  ])
})

describe('DictationModel', () => {
  const dirs: string[] = []
  const temp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'alraune-model-'))
    dirs.push(d)
    return d
  }
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

  function archive(): { data: Buffer; source: ModelSource } {
    const d = temp()
    mkdirSync(join(d, 'm'))
    for (const f of [...MODEL_FILES, 'README.md']) writeFileSync(join(d, 'm', f), f)
    execFileSync('tar', ['-cjf', join(d, 'a.tar.bz2'), '-C', d, 'm'])
    const data = readFileSync(join(d, 'a.tar.bz2'))
    return { data, source: { name: 'm', url: 'https://example.invalid/m', bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') } }
  }
  const respond = (data: Buffer): typeof fetch => (async () => new Response(new Uint8Array(data))) as typeof fetch

  it('downloads, checks, unpacks only the model files and deletes again', async () => {
    const { data, source } = archive()
    const root = join(temp(), 'model')
    const m = new DictationModel({ rootDir: root, source, fetch: respond(data) })
    expect(m.status()).toEqual({ state: 'missing' })
    const p = m.install()
    expect(m.status().state).toBe('downloading')
    await p
    expect(m.status()).toEqual({ state: 'ready' })
    expect(readdirSync(root)).toEqual(['m'])
    expect(readdirSync(m.dir()!).sort()).toEqual([...MODEL_FILES].sort())
    await m.remove()
    expect(existsSync(root)).toBe(false)
    expect(m.status()).toEqual({ state: 'missing' })
  })
  it('installs nothing with a wrong checksum', async () => {
    const { data, source } = archive()
    const root = temp()
    const m = new DictationModel({ rootDir: root, source: { ...source, sha256: '0'.repeat(64) }, fetch: respond(data) })
    await expect(m.install()).rejects.toThrow()
    expect(m.status().state).toBe('error')
    expect(m.dir()).toBeNull()
    expect(readdirSync(root)).toEqual([])
  })
})
