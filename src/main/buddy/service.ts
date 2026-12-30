// Desk buddy (buddy/README.md): finds the paired device on USB, keeps its display up to date and carries out its input.
// Everything the device sends is untrusted: it only refers to handles this service gave out for exactly this connection.
// Without Electron, so that it can be tested; ipc.ts passes in what needs it.
import type { BuddyLink, BuddyPower, BuddySettings, BuddyStatus } from '@shared/api/buddy'
import type { DictationEvent } from '@shared/api/dictation'
import type { PermissionCheck } from '@shared/api/phase2'
import { getLocale, t } from '@shared/i18n'
import type { Decision, UiEvent } from '@shared/types'
import { emitUi, internal } from '../bus'
import { getRepo } from '../context'
import { secretCipher } from '../hub/connectors'
import { checkCommandWorkspace } from '../permissions/levels'
import { defaultPermissions } from '../permissions/rules'
import { permissionContext } from '../permissions/store'
import { listQuotas } from '../quota/service'
import { answerDecision, isWaitedFor } from '../services/decisions'
import { drawIcon, lookOf, type Bitmap, type LookSource } from './look'
import { cardView, fingerprint, type CardView } from './cards'
import type { Port, UsbPort } from './port'
import { newHandle, type FromDevice, type Mood, type ToDevice } from './protocol'
import { validSettings } from './settings'
import { BuddySession, type LinkState } from './session'
import { limitRows, talkProjects, threadOverview, type ProjectOrder } from './state'
import { deviceText } from './text'

const ENABLED_KEY = 'buddy.enabled'
const PAIRED_KEY = 'buddy.paired'
interface StoredBuddy {
  id: string
  serial: string
  /** Pairing key, encrypted like connector secrets. */
  key: string
  pairedAt: string
}

export interface VoiceInput {
  /** 16 kHz mono, 16 bit little-endian; ignored if the Mac's microphone records. */
  push: (pcm: Buffer) => void
  /** Recording over; the final text still comes as an event. */
  stop: () => void
  kill: () => void
}

export interface BuddyDeps {
  supported: boolean
  listPorts: () => Promise<UsbPort[]>
  openPort: (path: string, on: { data: (chunk: string) => void; close: () => void }) => Port
  /** Is the screen of the Mac locked? Then nothing is shown and nothing accepted. */
  locked: () => boolean
  /** Name of this Mac for the display. */
  hostName: () => string
  startVoice: (source: 'device' | 'mac', onEvent: (e: DictationEvent) => void) => VoiceInput
  sendToCoordinator: (projectId: string, text: string) => void
  /** Order, chosen symbols and versions of the own images as in the sidebar. */
  sidebar: () => SidebarLook
  /** The project's own image, scaled to fit into a square of this edge length. */
  projectImage: (projectId: string, edge: number) => Bitmap | null
}

export interface SidebarLook extends ProjectOrder {
  symbols: Record<string, string>
  images: Record<string, string>
}

const TICK_MS = 5000
const PUSH_MS = 150
const LIMITS_MS = 60_000
const PING_MS = 15_000
/** A card must have been visible this long: otherwise a tap meant for the previous one would hit it. */
export const MIN_CARD_MS = 700
/** Longest recording (bytes of 16-bit audio). */
const MAX_AUDIO = 45 * 32_000
const VOICE_CONFIRM_MS = 120_000
const VOICE_TEXT = 700
const CHEER_MS = 8000
const IDLE_MS = 5 * 60_000

/** One icon is asked for at most this often per connection: once, and again after it got lost. */
const ICON_TRIES = 3
/** Older questions make no sound any more, for example after a new connection. */
const NEW_CARD_MS = 60_000

/** The strictest view of a command, whatever the user allowed for themselves. */
export function strictCheck(d: Decision, command: string): PermissionCheck {
  const ctx = permissionContext(d.projectId, d.threadId)
  return checkCommandWorkspace(defaultPermissions(d.projectId), ctx, command)
}

interface ShownCard {
  handle: string
  decisionId: string
  print: string
  at: number
  options: Map<string, string>
  message: Extract<ToDevice, { t: 'card' }>
}

interface Voice {
  projectId: string
  name: string
  input: VoiceInput | null
  bytes: number
  text: string
  /** Set while the text waits for the confirmation. */
  handle: string | null
  timer: ReturnType<typeof setTimeout> | null
}

export class BuddyService {
  private port: Port | null = null
  private portSerial: string | null = null
  private session: BuddySession | null = null
  private link: BuddyLink = 'off'
  private candidates: UsbPort[] = []
  private pairSerial: string | null = null
  private tick: ReturnType<typeof setInterval> | null = null
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  private last = new Map<string, string>()
  private limitsAt = 0
  private pingAt = 0
  private cheerUntil = 0
  private activeAt = 0
  private shown: ShownCard | null = null
  private readonly later = new Set<string>()
  private readonly projectHandles = new Map<string, string>()
  private voice: Voice | null = null
  /** Kept until something in the sidebar changes: the display is refreshed far more often. */
  private sidebarLook: SidebarLook | null = null
  /** Icons the device may ask for right now, by their name. */
  private readonly icons = new Map<string, { source: LookSource; projectId: string }>()
  private readonly iconTries = new Map<string, number>()
  private searching = false
  private settings: BuddySettings | null = null
  private power: BuddyPower | null = null
  /** Open cards that already made a sound, kept across connections: once per question. */
  private heard = new Set<string>()
  private newCard = false

  constructor(private readonly deps: BuddyDeps) {}

  // ---------- On, off, status ----------

  private stored(): StoredBuddy | null {
    const v = getRepo().getSetting<StoredBuddy | null>(PAIRED_KEY, null)
    return v && typeof v.id === 'string' && typeof v.key === 'string' && typeof v.serial === 'string' ? v : null
  }

  get enabled(): boolean {
    return this.deps.supported && getRepo().getSetting<unknown>(ENABLED_KEY, false) === true
  }

  status(): BuddyStatus {
    const p = this.stored()
    const d = this.session?.device
    return {
      supported: this.deps.supported,
      enabled: this.enabled,
      link: this.link,
      paired: p && { id: p.id, pairedAt: p.pairedAt },
      device: d ? { firmware: d.fw, board: d.board, mic: d.mic } : null,
      candidates: p ? [] : this.candidates.map((c) => c.serial),
      settings: this.settings,
      power: this.power
    }
  }

  start(): void {
    if (!this.enabled || this.tick) return
    internal.on('ui', this.onUi)
    internal.on('thread.finished', this.onFinished)
    this.setLink('none')
    this.tick = setInterval(() => void this.onTick(), TICK_MS)
    this.tick.unref?.()
    void this.onTick()
  }

  stop(): void {
    internal.off('ui', this.onUi)
    internal.off('thread.finished', this.onFinished)
    if (this.tick) clearInterval(this.tick)
    this.tick = null
    this.pairSerial = null
    this.closePort()
    this.setLink('off')
  }

  setEnabled(on: boolean): void {
    getRepo().setSetting(ENABLED_KEY, on)
    if (on) this.start()
    else this.stop()
    emitUi({ type: 'buddy.updated' })
  }

  private setLink(l: BuddyLink): void {
    if (this.link === l) return
    this.link = l
    emitUi({ type: 'buddy.updated' })
  }

  // ---------- USB ----------

  private async onTick(): Promise<void> {
    if (this.session) {
      this.session.tick()
      if (this.session?.state === 'connected') this.push()
      return
    }
    await this.search()
  }

  /** Opens a port only for the paired device, or for the one the user chose for pairing. */
  private async search(): Promise<void> {
    if (this.searching) return
    this.searching = true
    try {
      const ports = await this.deps.listPorts()
      if (!this.tick || this.session) return
      const before = this.candidates.map((c) => c.serial).join()
      this.candidates = ports
      if (before !== ports.map((c) => c.serial).join()) emitUi({ type: 'buddy.updated' })
      const wanted = this.stored()?.serial ?? this.pairSerial
      const port = wanted ? ports.find((p) => p.serial === wanted) : undefined
      if (port) this.connect(port)
      else this.setLink('none')
    } finally {
      this.searching = false
    }
  }

  private connect(p: UsbPort): void {
    let session: BuddySession | null = null
    try {
      const port = this.deps.openPort(p.path, {
        data: (chunk) => session?.receive(chunk),
        close: () => {
          if (session && this.session === session) {
            this.port = null
            this.closePort()
            this.setLink('none')
          }
        }
      })
      this.port = port
      this.portSerial = p.serial
      session = new BuddySession({
        write: (line) => port.write(line),
        paired: () => {
          const s = this.stored()
          return s && { id: s.id, key: secretCipher().decrypt(s.key) }
        },
        savePaired: (b) => {
          getRepo().setSetting(PAIRED_KEY, { id: b.id, serial: p.serial, key: secretCipher().encrypt(b.key), pairedAt: new Date().toISOString() } satisfies StoredBuddy)
          getRepo().addEvent('buddy.paired', { id: b.id })
          this.pairSerial = null
        },
        lang: getLocale,
        onState: (s) => this.onState(s),
        onMessage: (m) => this.onMessage(m)
      })
      this.session = session
      this.setLink('waiting')
      session.hello()
    } catch (err) {
      console.warn('[buddy] port:', (err as Error).message)
      this.closePort()
      this.setLink('busy')
    }
  }

  private closePort(): void {
    const port = this.port
    this.port = null
    this.portSerial = null
    this.session = null
    this.reset()
    port?.close()
  }

  /** Everything that belonged to one connection. */
  private reset(): void {
    this.last.clear()
    this.settings = null
    this.power = null
    this.shown = null
    this.limitsAt = 0
    this.projectHandles.clear()
    this.icons.clear()
    this.iconTries.clear()
    // Changes go unnoticed while the buddy is switched off
    this.sidebarLook = null
    this.endVoice()
  }

  private onState(s: LinkState): void {
    const codeOver = s === 'unpaired' && this.link === 'code'
    if (s !== 'connected') this.reset()
    this.setLink(s)
    // Run out, cancelled or guessed wrong too often: a new code only after another click
    if (codeOver) return this.cancelPairing()
    // The user's click on "Pair" also covers asking for the code
    if (s === 'unpaired' && this.pairSerial) this.session?.startPairing()
    if (s === 'connected') this.push()
  }

  // ---------- Settings of the device ----------

  changeSettings(change: unknown): void {
    const valid = change && typeof change === 'object' ? validSettings(change as Record<string, unknown>) : {}
    if (this.settings && Object.keys(valid).length) this.session?.send({ t: 'set', ...valid })
  }

  testTone(): void {
    if (this.settings) this.session?.send({ t: 'beep' })
  }

  private event(e: 'question' | 'done' | 'fail'): void {
    if (!this.deps.locked()) this.session?.send({ t: 'event', e })
  }

  // ---------- Pairing ----------

  async pair(serial: string): Promise<void> {
    if (!this.enabled || this.stored()) return
    // Throws if this Mac cannot store the key safely: say so now, not after the code
    secretCipher().encrypt('test')
    this.pairSerial = serial
    if (this.session && this.portSerial === serial) {
      this.session.startPairing()
      return
    }
    // Another device than the one tried before
    if (this.session) this.closePort()
    await this.search()
  }

  enterCode(code: string): 'ok' | 'wrong' | 'expired' {
    const r = this.session?.enterCode(code.replace(/\s/g, '')) ?? 'expired'
    if (r === 'expired') this.cancelPairing()
    return r
  }

  cancelPairing(): void {
    this.pairSerial = null
    this.session?.cancelPairing()
    if (!this.stored()) {
      this.closePort()
      this.setLink(this.tick ? 'none' : 'off')
    }
  }

  unpair(): void {
    this.session?.send({ t: 'unpair' })
    this.dropPairing()
  }

  private dropPairing(): void {
    getRepo().deleteSetting(PAIRED_KEY)
    getRepo().addEvent('buddy.unpaired', {})
    // Let the last line out before the port closes
    const session = this.session
    setTimeout(() => {
      if (this.session === session) this.closePort()
      this.setLink(this.tick ? 'none' : 'off')
    }, 200)
    emitUi({ type: 'buddy.updated' })
  }

  // ---------- To the display ----------

  private readonly onUi = (e: UiEvent): void => {
    if (e.type === 'harness.updated') this.limitsAt = Math.min(this.limitsAt, Date.now() - LIMITS_MS + 10_000)
    if (['sidebar.updated', 'projects.changed', 'project.updated', 'runa.updated'].includes(e.type)) this.sidebarLook = null
    if (['thread.updated', 'decision.updated', 'projects.changed', 'project.updated', 'harness.updated', 'sidebar.updated', 'runa.updated'].includes(e.type)) this.pushSoon()
  }

  private readonly onFinished = (e: { status?: string }): void => {
    if (e.status === 'review' || e.status === 'done') this.cheerUntil = Date.now() + CHEER_MS
    if (e.status === 'failed') this.event('fail')
    else if (e.status === 'review' || e.status === 'done') this.event('done')
    this.pushSoon()
  }

  pushSoon(): void {
    if (this.pushTimer || this.session?.state !== 'connected') return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      this.push()
    }, PUSH_MS)
  }

  /** Only what changed, one message per kind. */
  private sendIfNew(m: ToDevice): void {
    const text = JSON.stringify(m)
    if (this.last.get(m.t) === text) return
    if (this.session?.send(m)) this.last.set(m.t, text)
  }

  private mood(o: { run: number; wait: number }): Mood {
    const now = Date.now()
    if (o.run || o.wait) this.activeAt = now
    if (o.wait || this.shown) return 'wave'
    if (now < this.cheerUntil) return 'cheer'
    if (o.run) return 'work'
    return now - this.activeAt < IDLE_MS ? 'idle' : 'sleep'
  }

  push(): void {
    if (this.session?.state !== 'connected') return
    const now = Date.now()
    const clock = new Date(now).toTimeString().slice(0, 5)
    if (this.deps.locked()) {
      this.shown = null
      this.last.delete('card')
      this.endVoice()
      this.sendIfNew({ t: 'nocard' })
      // Ends a recording on the device and takes a spoken text off the display
      this.sendIfNew({ t: 'voice', phase: 'idle' })
      this.sendIfNew({ t: 'host', n: '' })
      this.sendIfNew({ t: 'projects', list: [] })
      this.icons.clear()
      this.sendIfNew({ t: 'limits', rows: [] })
      this.limitsAt = 0
      this.sendIfNew({ t: 'state', lang: getLocale(), now: clock, mood: 'sleep', run: 0, wait: 0, done: 0, threads: [] })
    } else {
      this.last.delete('voice')
      this.pushCard()
      const o = threadOverview(now, this.openCards().filter((d) => !d.threadId).map((d) => getRepo().getProject(d.projectId)?.name ?? ''))
      this.sendIfNew({ t: 'state', lang: getLocale(), now: clock, mood: this.mood(o), ...o })
      // After the time of day: quiet hours depend on it
      if (this.newCard) this.event('question')
      this.newCard = false
      this.sendIfNew({ t: 'host', n: deviceText(this.deps.hostName(), 40).text })
      this.sendIfNew({ t: 'projects', list: this.projectList() })
      if (now - this.limitsAt >= LIMITS_MS) {
        this.limitsAt = now
        this.sendIfNew({ t: 'limits', rows: limitRows(listQuotas(), now) })
      }
    }
    if (now - this.pingAt >= PING_MS) {
      this.pingAt = now
      this.session.send({ t: 'ping' })
    }
  }

  private projects(): ReturnType<typeof talkProjects> {
    this.sidebarLook ??= this.deps.sidebar()
    return talkProjects(this.sidebarLook)
  }

  private projectList(): Extract<ToDevice, { t: 'projects' }>['list'] {
    const edge = this.session?.device?.icons
    this.icons.clear()
    return this.projects().map((p) => {
      const entry = { k: this.projectHandle(p.id), n: p.name }
      if (!edge) return entry
      const source: LookSource = { symbol: this.sidebarLook?.symbols[p.id], image: this.sidebarLook?.images[p.id], color: p.color }
      const look = lookOf(source, edge)
      if (look.icon) this.icons.set(look.icon, { source, projectId: p.id })
      return { ...entry, c: look.bg, f: look.fg, ...(look.icon ? { i: look.icon } : {}) }
    })
  }

  /** Answers a request for an icon that is in the list right now; anything else gets nothing. */
  private sendIcon(name: string): void {
    const icon = this.icons.get(name)
    const edge = this.session?.device?.icons
    const tries = this.iconTries.get(name) ?? 0
    if (!icon || !edge || tries >= ICON_TRIES || this.deps.locked()) return
    this.iconTries.set(name, tries + 1)
    let pixels: Buffer | null = null
    try {
      pixels = drawIcon(icon.source, edge, (e) => this.deps.projectImage(icon.projectId, e))
    } catch (err) {
      console.warn('[buddy] project icon:', (err as Error).message)
    }
    this.session?.send({ t: 'icon', i: name, ...(pixels ? { d: pixels.toString('base64') } : {}) })
  }

  private projectHandle(id: string): string {
    let h = this.projectHandles.get(id)
    if (!h) this.projectHandles.set(id, (h = newHandle()))
    return h
  }

  // ---------- Cards ----------

  /** Open cards a run is still waiting on, oldest first. */
  private openCards(): Decision[] {
    const repo = getRepo()
    const rows = repo.db.prepare("SELECT id FROM decisions WHERE status = 'open' ORDER BY created_at, rowid").all() as { id: string }[]
    return rows
      .filter((r) => isWaitedFor(r.id))
      .map((r) => repo.getDecision(r.id))
      .filter((d): d is Decision => !!d && !repo.getProject(d.projectId)?.lockedByDevice)
  }

  private pushCard(): void {
    const open = this.openCards()
    for (const id of this.later) if (!open.some((d) => d.id === id)) this.later.delete(id)
    const fresh = open.filter((d) => !this.heard.has(d.id) && Date.now() - Date.parse(d.createdAt) < NEW_CARD_MS)
    this.heard = new Set(open.map((d) => d.id))
    this.newCard ||= fresh.length > 0
    const waiting = open.filter((d) => !this.later.has(d.id))
    // The card on the display stays there as long as it is open, a new one never slips under the finger
    const d = waiting.find((x) => x.id === this.shown?.decisionId) ?? waiting[0]
    if (!d) {
      this.shown = null
      this.last.delete('card')
      this.sendIfNew({ t: 'nocard' })
      return
    }
    const print = fingerprint(d)
    const more = waiting.length - 1
    if (this.shown?.decisionId !== d.id || this.shown.print !== print) this.shown = this.prepare(d, print)
    this.shown.message = { ...this.shown.message, more }
    this.last.delete('nocard')
    this.sendIfNew(this.shown.message)
  }

  private prepare(d: Decision, print: string): ShownCard {
    const view = cardView(d, strictCheck)
    const options = new Map<string, string>()
    const opts = view.options.map((o) => {
      const k = newHandle()
      options.set(k, o.id)
      return { k, l: o.label }
    })
    const handle = newHandle()
    return { handle, decisionId: d.id, print, at: Date.now(), options, message: { t: 'card', k: handle, perm: view.permission, title: view.title, text: view.text || this.whose(d, view), ro: view.readOnly, opts, more: 0 } }
  }

  /** Below a card that is only shown: which thread or project it belongs to. */
  private whose(d: Decision, view: CardView): string {
    if (!view.readOnly) return ''
    const th = d.threadId ? getRepo().getThread(d.threadId) : null
    return deviceText(th?.title ?? getRepo().getProject(d.projectId)?.name ?? '', 60).text
  }

  private result(k: string, ok: boolean, text: string): void {
    this.session?.send({ t: 'result', k, ok, text })
  }

  /** Check and answer without a pause in between: nothing can change on the way. */
  answer(k: string, option: string): boolean {
    const refuse = (text: string): false => {
      this.result(k, false, text)
      this.push()
      return false
    }
    const shown = this.shown
    if (this.deps.locked()) return refuse(t('Unlock the Mac first'))
    if (!shown || shown.handle !== k) return refuse(t('This card is no longer current'))
    if (Date.now() - shown.at < MIN_CARD_MS) return refuse(t('Please tap again'))
    const optionId = shown.options.get(option)
    const d = getRepo().getDecision(shown.decisionId)
    if (!d || d.status !== 'open' || !isWaitedFor(d.id) || fingerprint(d) !== shown.print) {
      this.shown = null
      return refuse(t('This card is no longer current'))
    }
    // Decided anew with what applies right now, not with what applied when the card was sent
    const view = cardView(d, strictCheck)
    if (!optionId || view.readOnly || !view.options.some((o) => o.id === optionId)) return refuse(t('Please confirm on the Mac'))
    this.shown = null
    getRepo().addEvent('buddy.answered', { decisionId: d.id, answer: optionId }, d.projectId, d.threadId)
    answerDecision(d.id, optionId)
    this.result(k, true, t('Answered'))
    this.push()
    return true
  }

  // ---------- Voice ----------

  private endVoice(): void {
    const v = this.voice
    this.voice = null
    if (!v) return
    if (v.timer) clearTimeout(v.timer)
    v.input?.kill()
  }

  private voiceError(text: string): void {
    this.endVoice()
    this.session?.send({ t: 'voice', phase: 'error', text: deviceText(text, 160).text })
  }

  private startTalking(projectHandle: string): void {
    this.endVoice()
    if (this.deps.locked()) return this.voiceError(t('Unlock the Mac first'))
    const id = [...this.projectHandles].find(([, h]) => h === projectHandle)?.[0]
    const project = id ? this.projects().find((p) => p.id === id) : undefined
    if (!project) return this.voiceError(t('Project not found'))
    const v: Voice = { projectId: project.id, name: project.name, input: null, bytes: 0, text: '', handle: null, timer: null }
    this.voice = v
    try {
      v.input = this.deps.startVoice(this.session?.device?.mic ? 'device' : 'mac', (e) => {
        if (this.voice === v) this.onVoice(v, e)
      })
      v.timer = setTimeout(() => this.stopTalking(), (MAX_AUDIO / 32_000 + 5) * 1000)
      this.session?.send({ t: 'voice', phase: 'listen' })
    } catch (err) {
      this.voiceError((err as Error).message)
    }
  }

  private stopTalking(): void {
    const v = this.voice
    if (!v?.input || v.handle) return
    this.session?.send({ t: 'voice', phase: 'think' })
    v.input.stop()
  }

  private onVoice(v: Voice, e: DictationEvent): void {
    if (e.kind === 'error') return this.voiceError(e.message)
    if (e.kind === 'partial') v.text = e.text
    if (e.kind !== 'final') return
    v.input = null
    if (v.timer) clearTimeout(v.timer)
    const spoken = deviceText(e.text, 100_000)
    if (!spoken.text) return this.voiceError(t('Nothing understood'))
    if (spoken.text.length > VOICE_TEXT) return this.voiceError(t('Too long, please say it more briefly'))
    // Sent is exactly what the display shows
    v.text = spoken.text
    v.handle = newHandle()
    v.timer = setTimeout(() => {
      if (this.voice !== v) return
      this.endVoice()
      this.session?.send({ t: 'voice', phase: 'idle' })
    }, VOICE_CONFIRM_MS)
    this.session?.send({ t: 'voice', phase: 'confirm', k: v.handle, text: v.text, n: v.name })
  }

  private sendVoice(k: string): void {
    const v = this.voice
    if (this.deps.locked()) return this.voiceError(t('Unlock the Mac first'))
    if (!v?.handle || v.handle !== k) return this.voiceError(t('This text is no longer current'))
    this.endVoice()
    try {
      if (!this.projects().some((p) => p.id === v.projectId)) throw new Error(t('Project not found'))
      this.deps.sendToCoordinator(v.projectId, v.text)
      getRepo().addEvent('buddy.spoken', { length: v.text.length }, v.projectId)
      this.session?.send({ t: 'voice', phase: 'sent', n: v.name })
    } catch (err) {
      this.voiceError((err as Error).message)
    }
  }

  // ---------- From the device ----------

  private onMessage(m: FromDevice): void {
    switch (m.t) {
      case 'answer':
        this.answer(m.k, m.o)
        return
      case 'later':
        if (this.shown?.handle === m.k) {
          this.later.add(this.shown.decisionId)
          this.shown = null
          this.push()
        }
        return
      case 'cards':
        this.later.clear()
        this.push()
        // Waiting for something the display does not get as a card
        if (!this.shown) this.result('', false, this.deps.locked() ? t('Unlock the Mac first') : t('Please confirm on the Mac'))
        return
      case 'icon':
        return this.sendIcon(m.i)
      case 'talk':
        return this.startTalking(m.p)
      case 'audio': {
        const v = this.voice
        if (!v?.input || v.handle) return
        v.bytes += m.d.length
        if (v.bytes > MAX_AUDIO) return this.stopTalking()
        v.input.push(m.d)
        return
      }
      case 'talk_end':
        return this.stopTalking()
      case 'talk_cancel':
        this.endVoice()
        this.session?.send({ t: 'voice', phase: 'idle' })
        return
      case 'talk_send':
        return this.sendVoice(m.k)
      case 'settings':
        this.settings = m.settings
        return emitUi({ type: 'buddy.updated' })
      case 'power':
        this.power = m.power
        return emitUi({ type: 'buddy.updated' })
      case 'forget':
        return this.dropPairing()
      case 'pong':
        return
    }
  }
}
