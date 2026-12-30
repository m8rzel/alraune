// Controls the dictation helper: at most one process at a time, events with a session ID.
// Without an Electron dependency, so that it can be tested with a substitute script.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { DictationEvent } from '@shared/api/dictation'
import { LineSplitter, dictationErrorText, parseHelperLine } from './protocol'
import { DictationTranscript } from './transcript'
import { PRODUCT_NAME } from '@shared/brand'
import { correctTerms } from '@shared/dictation-terms'
import { t } from '@shared/i18n'

export interface HelperCommand {
  cmd: string
  args?: string[]
  env?: Record<string, string>
}

export interface DictationControllerOptions {
  /** null = no helper available. */
  command: () => HelperCommand | null
  onEvent: (sessionId: string, e: DictationEvent) => void
  /** Wait time after stdin EOF until SIGTERM and after that until SIGKILL (ms). */
  stopGraceMs?: number
  /** Maximum duration of a recording, after which it ends as with "Stop" (default 60 min). */
  maxDurationMs?: number
}

// Pauses do not end a recording; this is only the safety net against a forgotten recording
const MAX_SESSION_MS = 60 * 60_000

interface Session {
  id: string
  child: ChildProcess
  /** final or error already reported. */
  done: boolean
  /** stop() was called: an end by signal is then intended, not a crash. */
  stopping: boolean
  exited: Promise<void>
}

export class DictationController {
  private current: Session | null = null

  constructor(private readonly opts: DictationControllerOptions) {}

  get running(): boolean {
    return !!this.current
  }

  get sessionId(): string | null {
    return this.current?.id ?? null
  }

  /** Starts a new session; a running one is killed hard first. */
  start(): string {
    const c = this.opts.command()
    if (!c) throw new Error(t('The dictation helper is missing from this installation.'))
    if (this.current) this.kill()
    const id = randomUUID()
    const child = spawn(c.cmd, c.args ?? [], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...c.env } })
    let resolveExit!: () => void
    const session: Session = { id, child, done: false, stopping: false, exited: new Promise<void>((r) => (resolveExit = r)) }
    this.current = session
    // Safety net: no recording without an end, even if the stop never arrives
    const cap = setTimeout(() => {
      if (this.current === session) void this.stop(id)
    }, this.opts.maxDurationMs ?? MAX_SESSION_MS)
    cap.unref?.()
    child.once('exit', () => clearTimeout(cap))
    const emit = (e: DictationEvent): void => {
      if (e.kind === 'final' || e.kind === 'error') {
        if (session.done) return
        session.done = true
      }
      this.opts.onEvent(id, e.kind === 'partial' || e.kind === 'final' ? { ...e, text: correctTerms(e.text) } : e)
    }
    // Full text of the session: restarts after pauses and new recognition tasks are appended, nothing is lost
    const transcript = new DictationTranscript()
    const handle = (line: string): void => {
      const e = parseHelperLine(line)
      if (!e) return
      if ((e.kind === 'partial' || e.kind === 'final') && e.whole) emit({ kind: e.kind, text: transcript.replace(e.text) })
      else if (e.kind === 'partial') emit({ kind: 'partial', text: transcript.partial(e.task ?? 0, e.text) })
      else if (e.kind === 'segment') emit({ kind: 'partial', text: transcript.segment(e.task ?? 0, e.text) })
      else if (e.kind === 'final') emit({ kind: 'final', text: transcript.partial(e.task ?? 0, e.text) })
      else emit(e)
    }
    const lines = new LineSplitter()
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => lines.push(d).forEach((l) => handle(l)))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => (stderr = (stderr + d).slice(-2000)))
    child.stdin?.on('error', () => {
      /* helper already gone */
    })
    let ended = false
    const end = (code: number | null, signal: NodeJS.Signals | null, spawnError?: Error): void => {
      if (ended) return
      ended = true
      lines.flush().forEach((l) => handle(l))
      if (!session.done && spawnError)
        emit({ kind: 'error', code: 'crashed', message: dictationErrorText('crashed', t('The dictation helper could not be started: {error}', { error: spawnError.message })) })
      else if (!session.done && !session.stopping && (code !== 0 || signal)) {
        // SIGABRT without output: usually the macOS privacy abort (usage description missing in the Info.plist of the launching app)
        const why = signal === 'SIGABRT' || code === 134 ? ` ${t('macOS cancelled access – is {product} running as a packaged app?', { product: PRODUCT_NAME })}` : ''
        const tail = stderr.trim().split('\n').pop()
        emit({
          kind: 'error',
          code: 'crashed',
          message: dictationErrorText('crashed', `${t('Dictation helper quit ({reason}).', { reason: signal ?? t('code {code}', { code: String(code) }) })}${why}${tail ? ` ${tail}` : ''}`)
        })
      } else if (!session.done) emit({ kind: 'final', text: transcript.text() }) // hard end: what was recognized so far stays
      this.opts.onEvent(id, { kind: 'end' })
      if (this.current === session) this.current = null
      resolveExit()
    }
    child.on('error', (err) => end(null, null, err))
    child.on('close', (code, signal) => end(code, signal))
    return id
  }

  /** Audio from another source (command with --stdin-audio): 16 kHz mono, 16 bit little-endian. */
  feed(sessionId: string, pcm: Buffer): void {
    const s = this.current
    if (s?.id === sessionId && !s.stopping) s.child.stdin?.write(pcm)
  }

  /** Ends the recording gently (close stdin, then SIGTERM, finally SIGKILL) and waits for the end. */
  async stop(sessionId?: string): Promise<void> {
    const s = this.current
    if (!s || (sessionId && s.id !== sessionId)) return
    const grace = this.opts.stopGraceMs ?? 4000
    s.stopping = true
    s.child.stdin?.end()
    const t1 = setTimeout(() => s.child.kill('SIGTERM'), grace)
    const t2 = setTimeout(() => s.child.kill('SIGKILL'), grace * 2)
    try {
      await s.exited
    } finally {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }

  /** End immediately (app quit, new session). */
  kill(): void {
    const s = this.current
    if (!s) return
    s.done = true
    s.child.kill('SIGKILL')
    this.current = null
  }
}
