// Preload of the hidden window that turns the H.264 picture of an Android device into JPEGs for the iPhone app
// (main/simulator/android-tools.ts). Imports nothing from the app: shared code would become a file a sandboxed preload cannot load.
import { ipcRenderer } from 'electron'

const CHANNEL = 'leitstand:sim-jpeg'
const CONFIG = 1
const KEY = 2
const QUALITY = 0.5
/** More pictures than this in work: leave some out instead of falling behind */
const MAX_BUSY = 3

const canvas = new OffscreenCanvas(1, 1)
let decoder: VideoDecoder | null = null
let count = 0
/** A second iPhone joins a running picture: until its first complete picture the changes in between belong to nothing */
let waitKey = true
let busy = 0
let last: Promise<unknown> = Promise.resolve()

async function send(frame: VideoFrame): Promise<void> {
  canvas.width = frame.displayWidth
  canvas.height = frame.displayHeight
  canvas.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0)
  frame.close()
  const jpg = await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })
  ipcRenderer.send(CHANNEL, new Uint8Array(await jpg.arrayBuffer()))
}

/** The newest picture waits, so that the last one always arrives */
let next: VideoFrame | null = null
function show(frame: VideoFrame): void {
  if (busy >= MAX_BUSY) {
    next?.close()
    next = frame
    return
  }
  busy++
  last = last
    .then(() => send(frame))
    .catch(() => undefined)
    .then(() => {
      busy--
      const n = next
      next = null
      if (n) show(n)
    })
}

ipcRenderer.on(CHANNEL, (_e, { tag, data, codec }: { tag: number; data: Uint8Array; codec?: string }) => {
  try {
    if (tag === CONFIG) {
      if (decoder && decoder.state !== 'closed') decoder.close()
      decoder = new VideoDecoder({ output: show, error: () => ipcRenderer.send(CHANNEL, 'error') })
      waitKey = true
      decoder.configure({ codec: codec!, description: data, optimizeForLatency: true })
    } else if (tag === KEY || !waitKey) {
      waitKey = false
      decoder?.decode(new EncodedVideoChunk({ type: tag === KEY ? 'key' : 'delta', timestamp: count++ * 16_667, data }))
    }
  } catch {
    ipcRenderer.send(CHANNEL, 'error')
  }
})
ipcRenderer.send(CHANNEL, 'ready')
