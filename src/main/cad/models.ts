// 3D models as artifacts: recognize them, read them, download them. The page itself comes from builder.ts.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { BrowserWindow } from 'electron'
import type { Artifact } from '@shared/types'
import { getLocale, t } from '@shared/i18n'
import { isModelHead, MODEL_HEAD_BYTES, readModelData, readModelInfo, unpackGeometry, type ModelInfo } from '@shared/model3d'
import { getCtx } from '../context'
import { escapeHtml, INSTRUCTIONS_CSS, instructionPages } from './instructions'

// Lists ask for every HTML artifact; the files of a version do not change, so the first look is enough
const seen = new Map<string, { key: string; model: boolean }>()

/** Is this artifact (kind and path of a version) a 3D model? */
export function isModelArtifact(kind: Artifact['kind'], path: string): boolean {
  if (kind !== 'html') return false
  const file = join(getCtx().dataDir, 'artifacts', path)
  try {
    const st = statSync(file)
    const key = `${st.size}/${st.mtimeMs}`
    const known = seen.get(file)
    if (known?.key === key) return known.model
    const head = Buffer.alloc(MODEL_HEAD_BYTES)
    const fd = openSync(file, 'r')
    let n = 0
    try {
      n = readSync(fd, head, 0, head.length, 0)
    } finally {
      closeSync(fd)
    }
    const model = isModelHead(head.subarray(0, n).toString('utf8'))
    if (seen.size > 5000) seen.clear()
    seen.set(file, { key, model })
    return model
  } catch {
    return false
  }
}

export function modelInfoOf(file: string): ModelInfo {
  const info = readModelInfo(readFileSync(file, 'utf8'))
  if (!info) throw new Error(t('This 3D model is damaged'))
  return info
}

export async function modelStep(file: string): Promise<Buffer> {
  const { runBuild } = await import('./builder')
  const { source, title } = modelInfoOf(file)
  return Buffer.from((await runBuild({ source, title, want: 'step' })).data, 'base64')
}

/** STL or 3MF with a finer mesh than the one in the page: only what is printed, several parts next to each other */
export async function modelPrintFile(file: string, format: 'stl' | '3mf'): Promise<Buffer> {
  const [{ runBuild }, { onPlate, stlFile, threeMfFile }] = await Promise.all([import('./builder'), import('./mesh-files')])
  const { source, title } = modelInfoOf(file)
  const r = await runBuild({ source, title, want: 'print' })
  const { parts } = unpackGeometry(Buffer.from(r.data, 'base64'))
  if (parts.length !== r.parts.length) throw new Error(t('This 3D model is damaged'))
  const plate = onPlate(parts, r.parts)
  return format === 'stl' ? stlFile(plate.parts) : threeMfFile(plate.parts, plate.infos)
}

/** The drawing as a PDF page in A3, followed by the building instructions in A4. As images without scripts, because both come from the build. */
export async function modelPdf(file: string): Promise<Buffer> {
  const page = readFileSync(file, 'utf8')
  const data = readModelData(page)
  const info = modelInfoOf(file)
  const svg = data ? unpackGeometry(gunzipSync(Buffer.from(data, 'base64'), { maxOutputLength: 200 * 1024 * 1024 })).drawing : ''
  if (!svg && !info.steps) throw new Error(t('There is no drawing for this model'))
  const { stepPictures } = await import('./builder')
  const guide = info.steps ? instructionPages(info, await stepPictures(page, false), getLocale() === 'de' ? 'de' : 'en') : ''
  const drawing = svg ? `<img class="drawing" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">` : ''
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>${escapeHtml(info.title)}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>@page{size:420mm 297mm;margin:0}@page guide{size:210mm 297mm;margin:16mm}html,body{margin:0}.drawing{display:block;width:420mm;height:296.5mm}${INSTRUCTIONS_CSS}</style>${drawing}${guide}`
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false } })
  // As a file: Chromium limits data URLs to 2 MB, pictures of many steps are larger
  const dir = mkdtempSync(join(tmpdir(), 'alraune-pdf-'))
  try {
    writeFileSync(join(dir, 'model.html'), html)
    await win.loadFile(join(dir, 'model.html'))
    return await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
  } finally {
    win.destroy()
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function modelPng(file: string, scale: 1 | 2): Promise<Buffer> {
  const { modelPicture } = await import('./builder')
  const b64 = await modelPicture(readFileSync(file, 'utf8'), { width: 1600 * scale, height: 1200 * scale })
  if (!b64) throw new Error(t('This device cannot draw the 3D view'))
  return Buffer.from(b64, 'base64')
}
