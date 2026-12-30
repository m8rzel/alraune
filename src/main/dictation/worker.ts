// Own process for dictation with the local speech model (Electron as Node, started by ./controller.ts like the Swift helper
// and with the same protocol: NDJSON on stdout, stop via EOF on stdin or SIGTERM). It starts the Swift helper only for
// recording (--capture) and recognizes speech with sherpa-onnx. An own process because the model needs about 1.4 GB
// of memory (free again after the recording) and an error in the native module must not take the app down.
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { LocalSession } from './local-session'
import { LineSplitter } from './protocol'
import type { WorkerConfig } from './worker-config'

/** How strongly the terms are preferred. Measured: up to 4 more hits, from 6 on it invents terms. */
const TERM_SCORE = 2.5

const emit = (o: Record<string, unknown>): void => void process.stdout.write(JSON.stringify(o) + '\n')
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Exit only once stdout has been written. */
function leave(code: number): void {
  process.stdout.write('', () => process.exit(code))
}

async function loadRecognizer(cfg: WorkerConfig): Promise<(samples: Float32Array) => Promise<string>> {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as {
    OfflineRecognizer: {
      createAsync(config: unknown): Promise<{
        createStream(hotwords?: string): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void }
        decodeAsync(stream: unknown): Promise<{ text: string }>
      }>
    }
  }
  const file = (name: string): string => join(cfg.modelDir, name)
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: file('encoder.int8.onnx'), decoder: file('decoder.int8.onnx'), joiner: file('joiner.int8.onnx') },
      tokens: file('tokens.txt'),
      modelType: 'nemo_transducer',
      modelingUnit: 'bpe',
      bpeVocab: file('bpe.vocab'),
      numThreads: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
      provider: 'cpu',
      debug: 0
    },
    decodingMethod: 'modified_beam_search',
    maxActivePaths: 4,
    hotwordsScore: TERM_SCORE
  })
  const terms = cfg.terms.join('/')
  return async (samples) => {
    const stream = terms ? recognizer.createStream(terms) : recognizer.createStream()
    stream.acceptWaveform({ samples, sampleRate: 16000 })
    return (await recognizer.decodeAsync(stream)).text
  }
}

function main(): void {
  const cfg = JSON.parse(process.env.ALRAUNE_DICTATION ?? '{}') as WorkerConfig
  const session = new LocalSession((text) => emit({ type: 'partial', text, whole: true }))
  let failed = false
  const fail = (code: string, message: string): void => {
    if (failed) return
    failed = true
    emit({ type: 'error', code, message })
    mic?.kill('SIGKILL')
    leave(2)
  }

  // Blocks for a moment while the native module loads: only call it once the recording runs
  const loadModel = (): ReturnType<typeof loadRecognizer> => {
    const loading = loadRecognizer(cfg)
    loading.then((r) => session.ready(r)).catch((err) => fail('recognition_failed', messageOf(err)))
    return loading
  }
  let finishing = false
  const finish = (loading: ReturnType<typeof loadRecognizer>): void => {
    if (finishing) return
    finishing = true
    loading
      .then(() => session.finish())
      .then((text) => {
        emit({ type: 'final', text, whole: true })
        leave(0)
      })
      .catch((err) => fail('recognition_failed', messageOf(err)))
  }

  let mic: ChildProcessByStdio<Writable, Readable, null> | null = null
  if (cfg.stdinAudio) {
    // Samples can be cut in half between two chunks
    let rest = Buffer.alloc(0)
    process.stdin.on('data', (d: Buffer) => {
      const all = Buffer.concat([rest, d])
      const even = all.length - (all.length % 2)
      rest = all.subarray(even)
      session.push(all.subarray(0, even))
      if (session.error) fail('recognition_failed', messageOf(session.error))
    })
    emit({ type: 'ready' })
    const loading = loadModel()
    const end = (): void => finish(loading)
    process.stdin.on('end', end)
    process.stdin.on('error', end)
    process.on('SIGTERM', end)
    process.on('SIGINT', end)
    return
  }

  mic = spawn(cfg.helper, [...(cfg.helperArgs ?? []), '--capture'], { stdio: ['pipe', 'pipe', 'inherit'] })
  mic.on('error', (err) => fail('crashed', messageOf(err)))
  mic.stdin.on('error', () => {
    /* recording already over */
  })
  const lines = new LineSplitter()
  mic.stdout.setEncoding('utf8')
  mic.stdout.on('data', (d: string) => lines.push(d).forEach(onLine))
  const model = loadModel()

  function onLine(line: string): void {
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line)
    } catch {
      return
    }
    if (o.type === 'audio' && typeof o.pcm === 'string') {
      session.push(Buffer.from(o.pcm, 'base64'))
      if (session.error) fail('recognition_failed', messageOf(session.error))
    } else if (o.type === 'error') {
      failed = true
      process.stdout.write(line + '\n')
      leave(2)
    } else if (o.type === 'ready' || o.type === 'level') process.stdout.write(line + '\n')
  }

  // The recording has ended (stopped, or the helper quit): recognize the rest
  mic.on('close', (code) => {
    if (failed) return
    lines.flush().forEach(onLine)
    if (failed) return
    if (code !== 0) return fail('crashed', `capture exit ${code}`)
    finish(model)
  })

  const stop = (): void => void mic?.stdin.end()
  process.stdin.on('end', stop)
  process.stdin.on('error', stop)
  process.stdin.resume()
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

main()
