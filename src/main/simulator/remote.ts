// Simulator of this Mac in the iPhone app (mobile/). Called by the remote control (handoff/remote.ts), which has already checked
// the device and cleaned the arguments. Not the sim.* channels of the tab: the phone gets less (no Mac clipboard, no files, no
// titles of other threads, no devices that were started elsewhere) and only operates a device while it is watching it.
import { randomUUID } from 'node:crypto'
import { androidReady, iosReady, simPlatform, type SimInput, type SimOrientation, type SimRemoteState, type SimSetup } from '@shared/api/simulator'
import { t } from '@shared/i18n'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { SimError } from './driver'
import * as sim from './service'

/** Path of the live picture; the WebView of the app cannot set a header, so a one-time token counts. */
export const SIM_STREAM_PREFIX = '/leitstand/sim/'
/** The token only opens the connection */
const TICKET_MS = 30_000
/** Without a sign of life from the app the picture ends (iOS freezes apps without closing connections). */
export const ALIVE_MS = 25_000
/** A finger that is not reported any more (network gone) is lifted. The app repeats the position while it is held. */
export const FINGER_MS = 2_000
const CHECK_MS = 1_000
/** Pictures wait on the Mac at most up to here; after that they are left out until the phone has caught up. */
const MAX_WAITING = 64 * 1024
/** WebKit shows a picture only when the next one arrives: when nothing moves any more, the last one is sent a second time. */
const REPEAT_MS = 120
const MAX_VIEWS = 4
/** Every thread opened in the app asks for the state; a complete setup is not looked up each time. */
const SETUP_MS = 60_000
const BOUNDARY = 'frame'
const PART = `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\n\r\n`

/** What is needed of an HTTP response */
export interface PictureSink {
  readonly writableLength: number
  writeHead(status: number, headers: Record<string, string>): unknown
  write(data: Buffer | string): unknown
  end(data?: string): unknown
  destroy(): unknown
  on(event: 'close' | 'drain', fn: () => void): unknown
}

interface View {
  threadId: string
  node: string
  seen: number
  finger: { up: SimInput; at: number } | null
  end: () => void
}

export interface SimulatorRemote {
  state(threadId: string): Promise<SimRemoteState>
  /** Device frame as data URL */
  frame(threadId: string): string | null
  /** Returns at once; the result comes with state() after sim.updated */
  open(threadId: string, udid: string): void
  close(threadId: string): Promise<void>
  /** Path of the live picture */
  ticket(threadId: string, node: string): Promise<{ path: string }>
  /** false = the picture has ended, the app fetches a new one */
  alive(threadId: string, node: string): Promise<boolean>
  input(threadId: string, node: string, inputs: SimInput[]): Promise<void>
  text(threadId: string, node: string, text: string): Promise<void>
  rotate(threadId: string, node: string, orientation: SimOrientation): Promise<void>
  repair(threadId: string, node: string): Promise<void>
  photo(threadId: string): Promise<{ name: string; data: string }>
  /** Answers GET /leitstand/sim/<token>/ */
  stream(path: string, node: string | null, out: PictureSink): Promise<void>
  shutdown(): void
}

export function createSimulatorRemote(opts: { enabled: () => boolean }): SimulatorRemote {
  const tickets = new Map<string, { threadId: string; node: string; expires: number }>()
  /** One picture per phone */
  const views = new Map<string, View>()
  const opening = new Map<string, string>()
  /** Closed while it was still starting */
  const cancelled = new Set<string>()
  /** Belongs to what the thread showed at that time; a device opened later makes it obsolete */
  const errors = new Map<string, { text: string; shown: string | null }>()
  let complete: { setup: SimSetup; at: number } | null = null
  const setupNow = async (): Promise<SimSetup> => {
    if (complete && Date.now() - complete.at < SETUP_MS) return complete.setup
    const setup = await sim.setup()
    complete = iosReady(setup) || (!setup.ios.supported && androidReady(setup)) ? { setup, at: Date.now() } : null
    return setup
  }

  const scopeOf = (threadId: string): sim.SimScope => {
    const th = getRepo().getThread(threadId)
    if (!th) throw new SimError(t('This thread no longer exists.'))
    const project = getRepo().getProject(th.projectId)
    if (project?.lockedByDevice) throw new SimError(t('The project is running on {device} right now.', { device: project.lockedByDevice }))
    return { projectId: th.projectId, threadId }
  }
  const usable = (threadId: string): boolean => {
    try {
      return opts.enabled() && sim.simulatorToolsAvailable(scopeOf(threadId).projectId)
    } catch {
      return false
    }
  }
  const viewOf = (threadId: string, node: string): View => {
    const v = views.get(node)
    if (!v || v.threadId !== threadId) throw new SimError(t('The picture of the simulator has ended. Open it again.'))
    v.seen = Date.now()
    return v
  }
  const liftFinger = (v: View): void => {
    const f = v.finger
    v.finger = null
    if (f) void sim.userInput(v.threadId, f.up).catch(() => undefined)
  }

  const timer = setInterval(() => {
    const now = Date.now()
    for (const [k, x] of tickets) if (x.expires <= now) tickets.delete(k)
    for (const v of [...views.values()]) {
      if (now - v.seen > ALIVE_MS || !usable(v.threadId)) v.end()
      else if (v.finger && now - v.finger.at > FINGER_MS) liftFinger(v)
    }
  }, CHECK_MS)
  timer.unref?.()

  return {
    async state(threadId) {
      const none: SimRemoteState = { available: false, missing: null, session: null, opening: null, error: null, devices: [] }
      if (!usable(threadId)) return none
      const setup = await setupNow()
      const { ios } = setup
      const android = androidReady(setup)
      if (!ios.supported && !android) return none
      const missing = android || iosReady(setup) ? null : !ios.xcode ? 'xcode' : !ios.runtime ? 'runtime' : 'helper'
      if (missing) return { ...none, available: true, missing }
      const devices = await sim.devices()
      const s = sim.session(threadId)
      if (errors.get(threadId)?.shown !== sim.runKey(threadId)) errors.delete(threadId)
      return {
        available: true,
        missing,
        session: s && {
          udid: s.device.udid,
          platform: simPlatform(s.device.udid),
          name: s.device.name,
          runtime: s.device.runtime,
          screen: s.screen,
          orientation: s.orientation,
          frame: s.frame && { width: s.frame.width, height: s.frame.height, screen: s.frame.screen, cornerRadius: s.frame.cornerRadius },
          openedAt: s.openedAt,
          agentStep: s.agentStep,
          inputBlocked: s.inputBlocked
        },
        opening: opening.get(threadId) ?? null,
        error: errors.get(threadId)?.text ?? null,
        devices: devices
          .filter((d) => d.family === 'iphone' || d.family === 'android')
          .filter((d) => (simPlatform(d.udid) === 'android' ? android : iosReady(setup)))
          .map((d) => {
            const running = d.state === 'booted' || d.state === 'booting'
            const blocked = d.threadId === threadId ? null : d.threadId ? 'in-use' : running && !d.startedHere ? 'elsewhere' : null
            return { udid: d.udid, name: d.name, runtime: d.runtime, running, blocked, platform: simPlatform(d.udid) }
          })
      }
    },

    frame(threadId) {
      const image = usable(threadId) ? (sim.session(threadId)?.frame?.image ?? null) : null
      // The app cannot show drawings (SVG) and then draws a plain frame itself
      return image?.startsWith('data:image/svg') ? null : image
    },

    open(threadId, udid) {
      const scope = scopeOf(threadId)
      if (!sim.simulatorToolsAvailable(scope.projectId)) throw new SimError(t('The simulator is only available for threads that work on this computer.'))
      if (opening.has(threadId)) return
      const tell = () => emitUi({ type: 'sim.updated', projectId: scope.projectId, threadId, devices: true })
      errors.delete(threadId)
      opening.set(threadId, '')
      void (async () => {
        const d = (await sim.devices()).find((x) => x.udid === udid)
        if (d) opening.set(threadId, d.name)
        tell()
        if (cancelled.has(threadId)) return
        await sim.attach(scope, udid, { remote: true })
        if (cancelled.has(threadId)) await sim.detach(threadId)
      })()
        .catch((err: unknown) => {
          if (!cancelled.has(threadId)) errors.set(threadId, { text: err instanceof Error ? err.message : String(err), shown: sim.runKey(threadId) })
        })
        .finally(() => {
          opening.delete(threadId)
          cancelled.delete(threadId)
          tell()
        })
    },

    async close(threadId) {
      scopeOf(threadId)
      errors.delete(threadId)
      if (opening.has(threadId)) cancelled.add(threadId)
      await sim.detach(threadId)
    },

    async ticket(threadId, node) {
      if (!usable(threadId)) throw new SimError(t('No simulator is open in this thread.'))
      // Already here, so that the app learns the reason: the stream itself can only end
      await sim.shownRun(threadId)
      for (const [k, x] of tickets) if (x.node === node) tickets.delete(k)
      const token = randomUUID()
      tickets.set(token, { threadId, node, expires: Date.now() + TICKET_MS })
      return { path: `${SIM_STREAM_PREFIX}${token}/` }
    },

    async alive(threadId, node) {
      const v = views.get(node)
      if (!v || v.threadId !== threadId) return false
      v.seen = Date.now()
      try {
        // Baguette keeps streaming the last picture when the device is ended elsewhere
        await sim.shownRun(threadId)
      } catch (err) {
        v.end()
        throw err
      }
      return true
    },

    async input(threadId, node, inputs) {
      const v = viewOf(threadId, node)
      const screen = sim.session(threadId)?.screen
      if (!screen) throw new SimError(t('No simulator is open in this thread.'))
      const cx = (n: number) => Math.min(screen.width - 0.5, Math.max(0.5, n))
      const cy = (n: number) => Math.min(screen.height - 0.5, Math.max(0.5, n))
      for (const raw of inputs) {
        if (views.get(node) !== v) return
        const i: SimInput = 'x1' in raw ? { ...raw, x1: cx(raw.x1), y1: cy(raw.y1), x2: cx(raw.x2), y2: cy(raw.y2) } : raw.type === 'down' || raw.type === 'move' || raw.type === 'up' ? { ...raw, x: cx(raw.x), y: cy(raw.y) } : raw
        // A movement without a finger on the glass: its beginning was lost or the finger has been lifted already
        if ((i.type === 'move' || i.type === 'up' || i.type === 'move2' || i.type === 'up2') && !v.finger) continue
        // The end of the previous gesture was lost
        if ((i.type === 'down' || i.type === 'down2') && v.finger) {
          const { up } = v.finger
          v.finger = null
          await sim.userInput(threadId, up)
          // The picture may have ended meanwhile: nobody would lift the new finger
          if (views.get(node) !== v) return
        }
        if (i.type === 'down' || i.type === 'move') v.finger = { up: { ...i, type: 'up' }, at: Date.now() }
        else if (i.type === 'down2' || i.type === 'move2') v.finger = { up: { ...i, type: 'up2' }, at: Date.now() }
        else if (i.type === 'up' || i.type === 'up2') v.finger = null
        await sim.userInput(threadId, i)
      }
    },

    async text(threadId, node, text) {
      viewOf(threadId, node)
      await sim.paste(threadId, text)
    },
    async rotate(threadId, node, orientation) {
      liftFinger(viewOf(threadId, node))
      await sim.rotate(threadId, orientation)
    },
    async repair(threadId, node) {
      viewOf(threadId, node)
      await sim.repairInput(threadId)
    },
    async photo(threadId) {
      if (!usable(threadId)) throw new SimError(t('No simulator is open in this thread.'))
      await sim.shownRun(threadId)
      const { data, device } = await sim.photo(threadId, 'jpg')
      return { name: `${device}.jpg`, data: data.toString('base64') }
    },

    async stream(path, node, out) {
      const refuse = (status: number, text: string) => {
        out.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        out.end(text)
      }
      const token = path.slice(SIM_STREAM_PREFIX.length).replace(/\/$/, '')
      const tk = tickets.get(token)
      if (!tk || !node || tk.node !== node || tk.expires <= Date.now() || !usable(tk.threadId)) return refuse(403, t('Preview expired'))
      tickets.delete(token)
      views.get(node)?.end()
      if (views.size >= MAX_VIEWS) return refuse(429, t('Too many iPhones are watching.'))

      let stop: (() => void) | null = null
      let over = false
      let begun = false
      let next: Buffer | null = null
      let repeat: NodeJS.Timeout | undefined
      const send = (jpg: Buffer, again = false) => {
        next = null
        if (!begun) {
          begun = true
          out.writeHead(200, { 'content-type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'cross-origin' })
          out.write(PART)
        }
        out.write(jpg)
        out.write(`\r\n${PART}`)
        clearTimeout(repeat)
        if (!again) repeat = setTimeout(() => void (!over && !next && send(jpg, true)), REPEAT_MS)
      }
      const view: View = {
        threadId: tk.threadId,
        node,
        seen: Date.now(),
        finger: null,
        end: () => {
          if (over) return
          over = true
          clearTimeout(repeat)
          liftFinger(view)
          if (views.get(node) === view) views.delete(node)
          stop?.()
          // Not end(): a phone that no longer reads would keep the connection open
          if (begun) out.destroy()
          else refuse(410, t('The picture of the simulator has ended. Open it again.'))
        }
      }
      views.set(node, view)
      out.on('close', view.end)
      // The last picture must arrive even if nothing moves afterwards
      out.on('drain', () => void (!over && next && send(next)))
      try {
        stop = await sim.preview(
          tk.threadId,
          (jpg) => {
            if (over) return
            if (begun && out.writableLength > MAX_WAITING) next = Buffer.from(jpg)
            else send(Buffer.from(jpg))
          },
          view.end
        )
      } catch (err) {
        view.end()
        if (!(err instanceof SimError)) throw err
        return
      }
      if (over) stop()
    },

    shutdown() {
      clearInterval(timer)
      tickets.clear()
      for (const v of [...views.values()]) v.end()
    }
  }
}
