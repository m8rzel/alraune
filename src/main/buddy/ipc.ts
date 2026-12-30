// IPC of the desk buddy and what its service needs from Electron: lock screen, dictation, coordinator.
import { app, powerMonitor } from 'electron'
import { sendChat } from '../coordinator/coordinator'
import { VIA_BUDDY } from '../coordinator/turn-origin'
import { startVoiceInput } from '../dictation/ipc'
import { handle } from '../ipc/handle'
import { noteUserMessage } from '../runa/service'
import { registerStarter } from '../services/startup'
import { listPorts, openPort } from './port'
import { BuddyService } from './service'

let service: BuddyService | null = null
let locked = false

export function registerBuddyIpc(): void {
  // Test instance: a simulator behind a Unix socket instead of USB (buddy/sim/viewer.mjs --socket)
  const socket = process.env.LEITSTAND_TEST === '1' ? process.env.LEITSTAND_BUDDY_SOCKET : undefined
  const s = (service = new BuddyService({
    supported: process.platform === 'darwin',
    listPorts: socket ? async () => [{ path: `unix:${socket}`, serial: '00:00:00:00:00:01' }] : listPorts,
    openPort,
    locked: () => locked,
    startVoice: startVoiceInput,
    sendToCoordinator: (projectId, text) => {
      noteUserMessage(projectId)
      sendChat(projectId, text, VIA_BUDDY)
    }
  }))
  handle('buddy.status', () => s.status())
  handle('buddy.setEnabled', (on) => s.setEnabled(on === true))
  handle('buddy.pair', (serial) => s.pair(String(serial)))
  handle('buddy.enterCode', (code) => s.enterCode(String(code)))
  handle('buddy.cancelPairing', () => s.cancelPairing())
  handle('buddy.unpair', () => s.unpair())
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
