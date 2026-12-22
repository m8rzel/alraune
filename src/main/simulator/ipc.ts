// IPC of the simulator tab and lifecycle of the devices. Called in src/main/index.ts.
import { app, clipboard, ClipboardItem, shell, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { SIM_FRAME_CHANNEL, type SimCapture, type SimFrameEvent } from '@shared/api/simulator'
import type { SimOrientation } from '@shared/api/simulator'
import { t } from '@shared/i18n'
import type { UiEvent } from '@shared/types'
import { internal } from '../bus'
import { getRepo } from '../context'
import { handle, handleWithSender } from '../ipc/handle'
import { isKnownAttachment, storedPath } from '../ipc/attachments'
import { SimError } from './driver'
import { listSimGrants } from './grants-repo'
import { combineDrivers } from './combined-driver'
import { androidTools } from './android-tools'
import { createAndroidDriver } from './android-driver'
import { iosDriver } from './ios-driver'
import * as sim from './service'

function scopeOf(threadId: unknown): sim.SimScope {
  const th = typeof threadId === 'string' ? getRepo().getThread(threadId) : null
  if (!th) throw new SimError(t('This thread no longer exists.'))
  return { projectId: th.projectId, threadId: th.id }
}

const ORIENTATIONS: SimOrientation[] = ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']

const stamp = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`
}
const capture = (path: string): SimCapture => ({ path, name: basename(path) })

export function registerSimulatorIpc(): void {
  sim.setSimulatorDriver(combineDrivers({ ios: process.platform === 'darwin' ? iosDriver : null, android: createAndroidDriver(androidTools) }))

  handle('sim.setup', () => sim.setup())
  handle('sim.devices', () => sim.devices())
  handle('sim.session', (threadId) => sim.session(threadId))
  handle('sim.attach', (threadId, udid) => sim.attach(scopeOf(threadId), udid))
  handle('sim.detach', (threadId) => sim.detach(threadId))
  handle('sim.shutdown', (_threadId, udid) => sim.shutdown(udid))
  handle('sim.input', (threadId, input) => sim.userInput(threadId, input))
  handle('sim.paste', async (threadId, text) => sim.paste(threadId, text === null ? await clipboard.readText() : String(text)))
  handle('sim.rotate', (threadId, o) => {
    if (!ORIENTATIONS.includes(o)) throw new SimError('Unknown orientation')
    return sim.rotate(threadId, o)
  })
  handle('sim.appearance', (threadId, mode) => sim.appearance(threadId, mode))
  handle('sim.repairInput', (threadId) => sim.repairInput(threadId))
  handle('sim.elementAt', (threadId, x, y) => sim.elementAt(threadId, x, y))
  handle('sim.keyframe', (threadId) => sim.keyframe(threadId))
  handle('sim.grants', (projectId) => listSimGrants(projectId))
  handle('sim.revokeGrant', (projectId, udid) => sim.revoke(projectId, udid))

  // Frames go only to the window that watches, never over the event bus (remote control and sync listen there)
  const hooked = new WeakSet<WebContents>()
  handleWithSender('sim.watch', (sender, threadId) => {
    if (!sender) return
    if (!hooked.has(sender)) {
      hooked.add(sender)
      const id = sender
      sender.once('destroyed', () => sim.unwatchAll(id))
      sender.on('did-start-navigation', (e) => e.isMainFrame && !e.isSameDocument && sim.unwatchAll(id))
    }
    sim.watch(threadId, sender, {
      send: (tag, data) => {
        if (!sender.isDestroyed()) sender.send(SIM_FRAME_CHANNEL, { threadId, tag, data } satisfies SimFrameEvent)
      }
    })
  })
  handleWithSender('sim.unwatch', (sender, threadId) => {
    if (sender) sim.unwatch(threadId, sender)
  })

  // Pictures and videos are stored like attachments of the project, so they can go into the chat right away
  handle('sim.photo', async (threadId, copy) => {
    const { projectId } = scopeOf(threadId)
    const { data: png, device } = await sim.photo(threadId)
    const path = storedPath(`${device} ${stamp()}.png`, projectId)
    await writeFile(path, png)
    if (copy) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
    return capture(path)
  })
  handle('sim.record', async (threadId, on) => {
    if (on) {
      await sim.startRecording(threadId, storedPath(`${sim.deviceName(threadId)} ${stamp()}.mp4`, scopeOf(threadId).projectId))
      return null
    }
    const path = await sim.stopRecording(threadId)
    return path ? capture(path) : null
  })
  handle('sim.reveal', (path) => {
    if (isKnownAttachment(path) && existsSync(path)) shell.showItemInFolder(path)
  })

  void sim.adoptStarted().catch(() => undefined)
  const timer = setInterval(() => void sim.reapIdle().catch(() => undefined), 60_000)
  timer.unref()
  // Thread or project deleted, thread moved to another project: release its device
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type === 'thread.updated' || ev.type === 'projects.changed') sim.dropOrphans()
  })
  app.on('will-quit', () => {
    clearInterval(timer)
    sim.quit()
  })
}
