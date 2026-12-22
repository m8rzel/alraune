// Electron part of the Android driver: pictures, and the hidden window that turns H.264 into JPEGs for the iPhone app.
import { app, BrowserWindow, ipcMain, nativeImage, type IpcMainEvent } from 'electron'
import { join } from 'node:path'
import { codecOf, SIM_TAG } from '@shared/api/simulator'
import { markHelper } from '../windows'
import type { AndroidTools } from './android-driver'
import { turnedBack } from './pixels'
import { SCRCPY_FILE } from './scrcpy'

const FROM_WINDOW = 'leitstand:sim-jpeg'

/** build/android, see electron-builder.yml */
const shipped = (name: string) => (app.isPackaged ? join(process.resourcesPath, 'android', name) : join(app.getAppPath(), 'build', 'android', name))

export const androidTools: AndroidTools = {
  serverFile: () => shipped(SCRCPY_FILE),

  picture(png, { turns, points, format }) {
    if (!turns && !points && format === 'png') return png
    let img = nativeImage.createFromBuffer(png)
    if (img.isEmpty()) throw new Error('No picture')
    if (turns) {
      const r = turnedBack(img.toBitmap(), img.getSize(), turns)
      img = nativeImage.createFromBitmap(r.data, { width: r.width, height: r.height })
    }
    if (points) img = img.resize({ ...points, quality: 'best' })
    return format === 'png' ? img.toPNG() : img.toJPEG(80)
  },

  jpegs(onImage, onEnd) {
    // Decoding needs WebCodecs, which only a page has. Only as long as an iPhone is watching.
    const win = new BrowserWindow({
      show: false,
      width: 200,
      height: 200,
      webPreferences: { preload: join(__dirname, '../preload/sim-jpeg.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
    })
    markHelper(win)
    const { webContents } = win
    let over = false
    let ready = false
    const waiting: [number, Buffer][] = []
    const give = (tag: number, data: Buffer) => webContents.send(FROM_WINDOW, { tag, data, ...(tag === SIM_TAG.config ? { codec: codecOf(data) } : {}) })
    const onMessage = (e: IpcMainEvent, m: Uint8Array | 'ready' | 'error') => {
      if (over || e.sender !== webContents) return
      if (m === 'error') return end()
      if (m !== 'ready') return onImage(Buffer.from(m.buffer, m.byteOffset, m.byteLength))
      ready = true
      for (const [tag, data] of waiting.splice(0)) give(tag, data)
    }
    const stop = () => {
      if (over) return
      over = true
      ipcMain.off(FROM_WINDOW, onMessage)
      if (!win.isDestroyed()) win.destroy()
    }
    const end = () => {
      if (over) return
      stop()
      onEnd()
    }
    ipcMain.on(FROM_WINDOW, onMessage)
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    webContents.on('will-navigate', (e) => e.preventDefault())
    webContents.on('render-process-gone', end)
    win.once('closed', end)
    // An empty page of the app itself: WebCodecs only exists in a secure context, about:blank is none
    win.loadFile(shipped('blank.html')).catch(end)
    return {
      push(tag, data) {
        if (over) return
        if (ready) give(tag, data)
        else waiting.push([tag, Buffer.from(data)])
      },
      stop
    }
  }
}
