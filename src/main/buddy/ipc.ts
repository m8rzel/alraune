// IPC of the desk buddy and what its service needs from Electron: lock screen, dictation, coordinator.
import { execFile } from 'node:child_process'
import { hostname } from 'node:os'
import { app, nativeImage, powerMonitor } from 'electron'
import { sendChat } from '../coordinator/coordinator'
import { VIA_BUDDY } from '../coordinator/turn-origin'
import { startVoiceInput } from '../dictation/ipc'
import { handle } from '../ipc/handle'
import { projectImage, sidebarView } from '../projects/sidebar'
import { noteUserMessage } from '../runa/service'
import { listMandates } from '../runa/store'
import { registerStarter } from '../services/startup'
import { listPorts, openPort } from './port'
import { BuddyService } from './service'
import { homeAddresses } from './wireless'

let service: BuddyService | null = null
let locked = false

/** An image from a cloned repo can be a small file and still unpack to gigabytes; the size is in the header of a PNG. */
function tooLarge(url: string): boolean {
  const head = Buffer.from(url.slice(url.indexOf(',') + 1, url.indexOf(',') + 45), 'base64')
  return head.toString('latin1', 1, 4) === 'PNG' && head.length >= 24 && head.readUInt32BE(16) * head.readUInt32BE(20) > MAX_PIXELS
}
const MAX_PIXELS = 4096 * 4096

/** Name under which this Mac answers in the home network (Bonjour), without ".local". */
const localName = (): Promise<string> => new Promise((resolve) => execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 3000 }, (err, out) => resolve(err ? '' : out.trim())))

export function registerBuddyIpc(): void {
  // Test instance: a simulator behind a Unix socket instead of USB (buddy/sim/viewer.mjs --socket)
  const socket = process.env.LEITSTAND_TEST === '1' ? process.env.LEITSTAND_BUDDY_SOCKET : undefined
  const s = (service = new BuddyService({
    supported: process.platform === 'darwin',
    listPorts: socket ? async () => [{ path: `unix:${socket}`, serial: '00:00:00:00:00:01' }] : listPorts,
    openPort,
    locked: () => locked,
    hostName: () => process.env.LEITSTAND_DEVICE_NAME || hostname().replace(/\.local$/, ''),
    network: async () => ({ host: await localName(), ips: homeAddresses().slice(0, 3) }),
    startVoice: startVoiceInput,
    sendToCoordinator: (projectId, text) => {
      noteUserMessage(projectId)
      sendChat(projectId, text, VIA_BUDDY)
    },
    sidebar: () => {
      const { order, symbols, images } = sidebarView()
      return { order, symbols, images, tasked: listMandates().map((m) => m.projectId) }
    },
    projectImage: (projectId, edge) => {
      const url = projectImage(projectId)
      if (!url || tooLarge(url)) return null
      const img = nativeImage.createFromDataURL(url)
      const size = img.getSize()
      const scale = edge / Math.max(size.width, size.height)
      if (!Number.isFinite(scale)) return null
      const [width, height] = [size.width, size.height].map((n) => Math.max(1, Math.round(n * scale)))
      return { width, height, data: img.resize({ width, height, quality: 'best' }).toBitmap({ scaleFactor: 1 }) }
    }
  }))
  handle('buddy.status', () => s.status())
  handle('buddy.setEnabled', (on) => s.setEnabled(on === true))
  handle('buddy.pair', (serial) => s.pair(String(serial)))
  handle('buddy.enterCode', (code) => s.enterCode(String(code)))
  handle('buddy.cancelPairing', () => s.cancelPairing())
  handle('buddy.unpair', () => s.unpair())
  handle('buddy.set', (change) => s.changeSettings(change))
  handle('buddy.testTone', () => s.testTone())
  handle('buddy.setWireless', (on) => s.setWireless(on === true))
  handle('buddy.wifiScan', () => s.wifiScan())
  handle('buddy.wifiJoin', (name, password) => s.wifiJoin(name, password))
  handle('buddy.wifiForget', (name) => s.wifiForget(name))
  app.on('will-quit', () => service?.stop())
}

registerStarter('buddy', () => {
  // The events only report changes; the app may also start behind the lock screen
  locked = powerMonitor.getSystemIdleState(60) === 'locked'
  powerMonitor.on('lock-screen', () => {
    locked = true
    service?.push()
  })
  powerMonitor.on('unlock-screen', () => {
    locked = false
    service?.push()
  })
  service?.start()
})
