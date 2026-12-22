import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { PreloadBridge, PtyDataEvent } from '../shared/ipc'
import type { UiEvent } from '../shared/types'
import type { SimFrameEvent } from '../shared/api/simulator'

const bridge: PreloadBridge = {
  platform: process.platform,
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args) as never,
  onEvent(cb) {
    const l = (_: unknown, e: UiEvent) => cb(e)
    ipcRenderer.on('leitstand:event', l)
    return () => ipcRenderer.removeListener('leitstand:event', l)
  },
  pathForFile(file) {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  onPty(cb) {
    const l = (_: unknown, e: PtyDataEvent) => cb(e)
    ipcRenderer.on('leitstand:pty', l)
    return () => ipcRenderer.removeListener('leitstand:pty', l)
  },
  onSim(cb) {
    const l = (_: unknown, e: SimFrameEvent) => cb(e)
    ipcRenderer.on('leitstand:sim', l)
    return () => ipcRenderer.removeListener('leitstand:sim', l)
  }
}

contextBridge.exposeInMainWorld('leitstand', bridge)
