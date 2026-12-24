// Hidden windows for 3D models: one runs the code of a part with the CAD kernel, the other draws a finished page for the
// agent. The code comes from an agent or, in a shared project, from someone else, so it never runs in the main process:
// each run gets a fresh window with the OS sandbox, no preload, its own empty session without any network (dead proxy,
// blocked requests, strict CSP) and a hard time limit after which the window is destroyed.
import { app, BrowserWindow, session, type Session } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Script } from 'node:vm'
import { t } from '@shared/i18n'
import { MODEL_PAGE_MAX_BYTES, MODEL_SOURCE_MAX, modelPage, type BuildRequest, type BuildResult, type ModelInfo, type SnapshotOptions } from '@shared/model3d'
import { parseBuildAnswer } from './answer'

export const CAD_SCHEME = 'alraune-cad'
const BUILD_MS = 90_000
const PICTURE_MS = 30_000

/** The build is wrong because of the model's code: text for the agent, no stack */
export class ModelBuildError extends Error {}

const cadDir = (): string => join(app.getAppPath(), 'out/cad')
const FILES: Record<string, string> = { '/builder.js': 'text/javascript; charset=utf-8', '/occt-wasm.wasm': 'application/wasm' }
// new Function is how the model's code runs; everything else that could reach out is closed
const BUILDER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'self'; webrtc 'block'; base-uri 'none'; form-action 'none'"
const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; webrtc 'block'; base-uri 'none'; form-action 'none'"

let page = ''
let ses: Session | null = null
function cadSession(): Session {
  if (ses) return ses
  const s = session.fromPartition('alraune-cad', { cache: false })
  s.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
  s.setPermissionCheckHandler(() => false)
  s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(alraune-cad:|data:|blob:)/.test(d.url) }))
  void s.setProxy({ proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' })
  s.on('will-download', (e) => e.preventDefault())
  s.protocol.handle(CAD_SCHEME, async (req) => {
    const u = new URL(req.url)
    const answer = (body: string | Buffer, type: string, csp: string): Response =>
      new Response(body, { headers: { 'Content-Type': type, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' } })
    if (u.hostname === 'page') return answer(page, 'text/html; charset=utf-8', PAGE_CSP)
    if (u.pathname === '/') return answer('<!DOCTYPE html><meta charset="utf-8"><title>CAD</title><script type="module" src="builder.js"></script>', 'text/html; charset=utf-8', BUILDER_CSP)
    const type = FILES[u.pathname]
    if (!type) return new Response('Not found', { status: 404 })
    return answer(await readFile(join(cadDir(), u.pathname.slice(1))), type, BUILDER_CSP)
  })
  return (ses = s)
}

async function inWindow<T>(host: 'builder' | 'page', ms: number, tooSlow: string, code: string): Promise<T> {
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: { session: cadSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false, backgroundThrottling: false }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const wc = win.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    wc.setAudioMuted(true)
    const end = new Promise<never>((_r, reject) => {
      timer = setTimeout(() => reject(new ModelBuildError(tooSlow)), ms)
      wc.on('render-process-gone', () => reject(new ModelBuildError('The CAD process ran out of memory or crashed. Simplify the model.')))
    })
    end.catch(() => undefined)
    const work = win.loadURL(`${CAD_SCHEME}://${host}/`).then(() => wc.executeJavaScript(code) as Promise<T>)
    work.catch(() => undefined) // rejects once more when the window is destroyed after the time limit
    return await Promise.race([work, end])
  } finally {
    clearTimeout(timer)
    win.destroy()
  }
}

// One after the other: the kernel takes several hundred MB, and the picture window shares the page variable
let chain: Promise<unknown> = Promise.resolve()
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn)
  chain = p.catch(() => undefined)
  return p
}

/** Only compiles, never runs: finds syntax errors with their line, which the builder window cannot name. */
export function checkSyntax(source: string): void {
  if (source.length > MODEL_SOURCE_MAX) throw new ModelBuildError(`The source is too long (${source.length} characters, at most ${MODEL_SOURCE_MAX}).`)
  if (/^\s*(import|export)\s/m.test(source)) throw new ModelBuildError('No import or export: all functions are already available. End the code with return.')
  try {
    new Script(`(async()=>{\n${source}\n})`, { filename: 'model.js', lineOffset: -1 })
  } catch (e) {
    const line = /^model\.js:(\d+)/.exec(e instanceof Error ? (e.stack ?? '') : '')?.[1]
    throw new ModelBuildError(`${line ? `Line ${line}: ` : ''}${e instanceof Error ? e.message : String(e)}`)
  }
}

export async function runBuild(req: BuildRequest): Promise<BuildResult> {
  checkSyntax(req.source)
  const raw = await queued(() => inWindow<unknown>('builder', BUILD_MS, `The build took longer than ${BUILD_MS / 1000} seconds and was stopped. Look for endless loops or simplify the model.`, `window.alrauneBuild(${JSON.stringify(req)})`))
  const a = parseBuildAnswer(raw)
  if (!a.ok) throw new ModelBuildError(a.error)
  return a.result
}

let viewer: string | null = null
async function viewerCode(): Promise<string> {
  if (!viewer) viewer = gzipSync(await readFile(join(cadDir(), 'viewer.js')), { level: 9 }).toString('base64')
  return viewer
}

export interface BuiltModel {
  info: ModelInfo
  html: string
  logs: string[]
}

/** Builds the part and puts the page together. */
export async function buildModelPage(title: string, source: string): Promise<BuiltModel> {
  const code = await viewerCode().catch(() => {
    throw new Error(t('The 3D files of the app are missing. Reinstall the app.'))
  })
  const rest = Buffer.byteLength(JSON.stringify(source)) * 1.2 + code.length + 40_000
  const maxBytes = Math.floor((MODEL_PAGE_MAX_BYTES - rest) * 0.74)
  const r = await runBuild({ source, title, want: 'view', maxBytes })
  const info: ModelInfo = { format: 1, unit: 'mm', title, source, size: r.size, min: r.min, volume: r.volume, area: r.area, parts: r.parts, warnings: r.warnings }
  const html = modelPage(info, r.data, code)
  if (Buffer.byteLength(html) > MODEL_PAGE_MAX_BYTES + 60_000) throw new ModelBuildError('The model is too large to save. Simplify it.')
  return { info, html, logs: r.logs }
}

/** Picture of a model page with four views (PNG in base64); null if this device cannot draw 3D in the background. */
export async function modelPicture(html: string, options: SnapshotOptions = {}): Promise<string | null> {
  const code = `(async()=>{for(let i=0;i<200&&!window.AlrauneModelViewer?.snapshot({width:2,height:2});i++)await new Promise(r=>setTimeout(r,50));return window.AlrauneModelViewer?.snapshot(${JSON.stringify(options)})??''})()`
  try {
    const url = await queued(() => {
      page = html
      return inWindow<unknown>('page', PICTURE_MS, 'The picture took too long.', code)
    })
    const m = typeof url === 'string' ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(url) : null
    return m ? m[1] : null
  } catch (e) {
    console.warn('[cad] picture:', e instanceof Error ? e.message : e)
    return null
  } finally {
    page = ''
  }
}
