// Download in all formats: standalone HTML file, ZIP with everything (plus index.html and README), PDF, PNG,
// Markdown source or original file. Exports contain no internal identifiers, no local paths and load nothing from
// the app: images, styles and scripts from the version folder are embedded, references to the artifact scheme removed.
import { BrowserWindow, dialog } from 'electron'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { downloadOptions, type DownloadFormat } from '@shared/download'
import { INBOX_PROJECT_ID, type Artifact } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { getCtx, getRepo } from '../context'
import { designExportBase, readDesign } from './design'
import { capturePng, exportBoardPng, exportDesignPdf } from './design-pdf'
import { designDirOf, getVersionPath } from './library'
import { isModelArtifact, modelDrawingPdf, modelPng, modelPrintFile, modelStep } from '../cad/models'
import { exportArtifact } from './library-browse'
import { buildZip } from './zip'
import { markdownDocument, markdownToHtml } from './markdown-page'
import { getLocale, localeTag, t } from '@shared/i18n'
import { hullRow, shownIn } from '../sync/pieces'
import { ensureInbox } from '../threads/inbox'

const MAX_TOTAL = 200 * 1024 * 1024
const MAX_INLINE = 25 * 1024 * 1024
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
}

const artifactsRoot = () => join(getCtx().dataDir, 'artifacts')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function requireArtifact(id: string): Artifact {
  const a = getRepo().getArtifact(id)
  if (!a) throw new Error(t('Artifact not found'))
  return a
}

/** Folder and main file of a version (never outside the artifact storage). */
function versionFiles(a: Artifact, version: number): { dir: string; main: string } {
  const main = resolve(artifactsRoot(), getVersionPath(a.id, version))
  if (!main.startsWith(artifactsRoot() + sep)) throw new Error(t('Invalid path'))
  if (!existsSync(main)) throw new Error(t('The files of this version are missing'))
  return { dir: dirname(main), main }
}

const versionOf = (a: Artifact, version?: number) => (version && version >= 1 && version <= a.version ? version : a.version)

/** File name without extension: title, for older versions with "vN". */
export function downloadBaseName(a: Artifact, version?: number): string {
  const v = versionOf(a, version)
  return designExportBase(a.title) + (v === a.version ? '' : ` v${v}`)
}

const isRelativeRef = (v: string) => !!v && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(v)

function readInside(root: string, fromDir: string, ref: string): { file: string; data: Buffer } | null {
  let clean: string
  try {
    clean = decodeURIComponent(ref.split(/[?#]/)[0])
  } catch {
    return null
  }
  const file = resolve(fromDir, clean)
  if (!file.startsWith(root + sep)) return null
  try {
    // Never follow links: the real path must also lie in the version folder
    const st = lstatSync(file)
    if (!st.isFile() || st.size > MAX_INLINE || !realpathSync(file).startsWith(realpathSync(root) + sep)) return null
    return { file, data: readFileSync(file) }
  } catch {
    return null
  }
}

const dataUrl = (file: string, data: Buffer) => `data:${MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'};base64,${data.toString('base64')}`

/** Embed url(…) in CSS (relative to the CSS file). */
function inlineCss(css: string, fromDir: string, root: string): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, ref: string) => {
    if (!isRelativeRef(ref.trim())) return m
    const hit = readInside(root, fromDir, ref.trim())
    return hit ? `url("${dataUrl(hit.file, hit.data)}")` : m
  })
}

/** Embeds all relative references of an HTML page, removes references to the artifact scheme. */
export function inlineHtml(html: string, fromDir: string, root: string): string {
  let out = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) return tag
    const href = /\bhref\s*=\s*(["'])([^"']+)\1/i.exec(tag)?.[2]
    if (!href || !isRelativeRef(href)) return tag
    const hit = readInside(root, fromDir, href)
    return hit ? `<style>${inlineCss(hit.data.toString('utf8'), dirname(hit.file), root).replace(/<\/style/gi, '<\\/style')}</style>` : tag
  })
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, a: string, css: string, b: string) => a + inlineCss(css, fromDir, root) + b)
  out = out.replace(/\b(src|href|poster)\s*=\s*(["'])([^"']*)\2/gi, (m, attr: string, q: string, ref: string) => {
    if (!isRelativeRef(ref) || /\.html?$/i.test(ref.split(/[?#]/)[0])) return m
    const hit = readInside(root, fromDir, ref)
    return hit ? `${attr}=${q}${dataUrl(hit.file, hit.data)}${q}` : m
  })
  out = out.replace(/\bstyle\s*=\s*(["'])([^"']*url\([^"']*)\1/gi, (_m, q: string, css: string) => `style=${q}${inlineCss(css, fromDir, root)}${q}`)
  return stripInternal(out)
}

/** Nothing that only works in the app or gives it away: references to the artifact scheme, editor markers. */
export function stripInternal(html: string): string {
  return html.replace(new RegExp(`${ARTIFACT_SCHEME}://[^"'\\s)<>]*`, 'g'), '').replace(/\sdata-ls-id\s*=\s*(["'])[^"']*\1/g, '')
}

/** Standalone view of a design: all boards, page with arrow keys/Page Up-Down, slides individually. */
function designHtml(a: Artifact, version: number): string {
  const d = readDesign(a.id, version)
  const { dir } = versionFiles(a, version)
  const slides = d.manifest.mode === 'slides'
  const sections = d.manifest.boards
    .map((b, i) => {
      const file = join(dir, 'boards', `${b.id}.html`)
      const raw = existsSync(file) ? readFileSync(file, 'utf8') : `<!doctype html><p>${esc(t('Board missing'))}</p>`
      const html = inlineHtml(raw, dirname(file), dir)
      return `<section class="board" id="board-${i + 1}" data-w="${b.width}" data-h="${b.height}"><h2>${esc(b.name)}${b.group ? ` <small>${esc(b.group)}</small>` : ''}</h2><div class="frame" style="aspect-ratio:${b.width}/${b.height};max-width:min(${b.width}px, calc((100vh - 140px) * ${b.width} / ${b.height}))"><iframe sandbox="allow-scripts" title="${esc(b.name)}" width="${b.width}" height="${b.height}" srcdoc="${esc(html)}"></iframe></div></section>`
    })
    .join('\n')
  const nav = d.manifest.boards.map((b, i) => `<a href="#board-${i + 1}">${esc(b.name)}</a>`).join('')
  return `<!doctype html>
<html lang="${getLocale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(a.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f4f4f2;--fg:#1d1d1b;--mute:#6b6b66;--line:#00000014}
@media (prefers-color-scheme:dark){:root{--bg:#1b1b1a;--fg:#ecece8;--mute:#9b9b95;--line:#ffffff1a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:12px 20px;background:var(--bg);border-bottom:1px solid var(--line)}
header h1{font-size:15px;margin:0}nav{display:flex;flex-wrap:wrap;gap:4px}nav a{color:var(--mute);text-decoration:none;padding:2px 8px;border-radius:6px}
nav a.on,nav a:hover{color:var(--fg);background:var(--line)}.hint{margin-left:auto;color:var(--mute);font-size:12px}
main{padding:24px 20px 80px;display:flex;flex-direction:column;gap:40px;align-items:center}
.board{width:100%;display:flex;flex-direction:column;align-items:center;gap:8px;scroll-margin-top:72px}
.board h2{font-size:13px;font-weight:500;color:var(--mute);margin:0;align-self:center}.board h2 small{font-weight:400;opacity:.7}
.frame{width:100%;position:relative;overflow:hidden;background:#fff;border-radius:6px;box-shadow:0 1px 3px #0002}
.frame iframe{position:absolute;inset:0 auto auto 0;border:0;transform-origin:0 0;background:#fff}
body.slides .board{display:none}body.slides .board.on{display:flex}
</style></head>
<body class="${slides ? 'slides' : ''}">
<header><h1>${esc(a.title)}</h1><nav>${nav}</nav><span class="hint">${esc(t('← → to browse'))}</span></header>
<main>
${sections}
</main>
<script>
const boards=[...document.querySelectorAll('.board')],links=[...document.querySelectorAll('nav a')];let i=0
const fit=()=>boards.forEach(b=>{const f=b.querySelector('.frame'),fr=f.querySelector('iframe');fr.style.transform='scale('+(f.clientWidth/Number(b.dataset.w))+')'})
const show=(n,scroll=true)=>{i=Math.max(0,Math.min(boards.length-1,n));boards.forEach((b,k)=>b.classList.toggle('on',k===i));links.forEach((l,k)=>l.classList.toggle('on',k===i));fit();if(scroll&&!document.body.classList.contains('slides'))boards[i].scrollIntoView({behavior:'smooth',block:'start'})}
addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key
if(['ArrowRight','ArrowDown','PageDown',' '].includes(k)){e.preventDefault();show(i+1)}else if(['ArrowLeft','ArrowUp','PageUp'].includes(k)){e.preventDefault();show(i-1)}else if(k==='Home'){e.preventDefault();show(0)}else if(k==='End'){e.preventDefault();show(boards.length-1)}})
links.forEach((l,k)=>l.addEventListener('click',e=>{e.preventDefault();show(k)}))
addEventListener('resize',fit);show(0,false)
</script>
</body></html>
`
}

function markdownSource(dir: string): string {
  const md = readdirSync(dir).find((f) => /\.(md|markdown)$/i.test(f) && lstatSync(join(dir, f)).isFile())
  if (!md) throw new Error(t('No Markdown source available'))
  return readFileSync(join(dir, md), 'utf8')
}

/** Standalone HTML file of the artifact. */
export function selfContainedHtml(artifactId: string, version?: number): string {
  const a = requireArtifact(artifactId)
  const v = versionOf(a, version)
  if (designDirOf(a.kind, getVersionPath(a.id, v))) return designHtml(a, v)
  if (a.kind === 'html') {
    const { dir, main } = versionFiles(a, v)
    return inlineHtml(readFileSync(main, 'utf8'), dir, dir)
  }
  if (a.kind === 'markdown') {
    // Fully rendered (GFM: tables, tasks, links, images), raw HTML in the text is not taken over
    const { dir } = versionFiles(a, v)
    const body = markdownToHtml(markdownSource(dir))
    return inlineHtml(markdownDocument(a.title, body), dir, dir)
  }
  throw new Error(t('There is no HTML file for this kind'))
}

function readme(a: Artifact, version: number, files: string[], extra: string): string {
  const date = new Date().toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })
  return [
    `# ${a.title}`,
    '',
    t('Exported from {product} on {date}, version {version}.', { product: PRODUCT_NAME, date, version }),
    '',
    extra,
    '',
    `## ${t('Contents')}`,
    '',
    ...files.map((f) => `- ${f}`),
    ''
  ].join('\n')
}

function walkFiles(dir: string): { rel: string; data: Buffer }[] {
  const out: { rel: string; data: Buffer }[] = []
  let total = 0
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith('.')) continue
      const p = join(d, name)
      const st = lstatSync(p) // links are skipped, never followed
      if (st.isDirectory()) walk(p)
      else if (st.isFile()) {
        total += st.size
        if (total > MAX_TOTAL) throw new Error(t('Too large to export (over 200 MB)'))
        out.push({ rel: relative(dir, p).split(sep).join('/'), data: readFileSync(p) })
      }
    }
  }
  walk(dir)
  return out
}

function zipAll(a: Artifact, version: number): Buffer {
  return buildZip(zipEntries(a, version, designExportBase(a.title)))
}

/** Entries for an artifact's ZIP under the folder base (also for the ZIP of a whole project). */
function zipEntries(a: Artifact, version: number, base: string): { name: string; data: Buffer }[] {
  const { dir, main } = versionFiles(a, version)
  const design = !!designDirOf(a.kind, getVersionPath(a.id, version))
  // The design's own overview page or the generated Markdown page replaces a standalone index.html
  const files = walkFiles(dir).filter((f) => !((a.kind === 'markdown' || design) && f.rel === basename(main)))
  const entries = files.map((f) => ({ name: `${base}/${f.rel}`, data: /\.html?$/i.test(f.rel) ? Buffer.from(stripInternal(f.data.toString('utf8'))) : f.data }))
  const names = new Set(files.map((f) => f.rel))
  let extra: string
  if (design) {
    entries.push({ name: `${base}/index.html`, data: Buffer.from(designHtml(a, version)) })
    names.add('index.html')
    extra = t('Open index.html in a browser: all boards in one file, browse with the arrow keys. The individual boards are in boards/, the layout is in design.json.')
  } else if (a.kind === 'markdown') {
    entries.push({ name: `${base}/index.html`, data: Buffer.from(selfContainedHtml(a.id, version)) })
    names.add('index.html')
    extra = t('index.html shows the typeset text; the .md file is the source.')
  } else {
    extra = t('Open {file} in a browser. All files are next to it; the page does not need the app.', { file: basename(main) })
  }
  entries.push({ name: `${base}/README.md`, data: Buffer.from(readme(a, version, [...names, 'README.md'].sort(), extra)) })
  return entries
}

/** File name of the project ZIP (for the save dialog, before packing). */
export function projectZipName(projectId: string): string {
  const project = getRepo().getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  return `${designExportBase(project.name)}.zip`
}

/**
 * All artifacts of a project (each at its current state) in one ZIP: one folder per artifact as in the single ZIP,
 * files and images as originals, links in the README. At most 200 MB.
 */
export function projectZip(projectId: string): { name: string; data: Buffer } {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  const root = designExportBase(project.name)
  const entries: { name: string; data: Buffer }[] = []
  const used = new Set<string>(['readme.md'])
  const listed: string[] = []
  const missing: string[] = []
  const links: string[] = []
  let total = 0
  for (const a of repo.listArtifacts(projectId)) {
    if (a.kind === 'link') {
      links.push(`- ${a.title}: ${a.path}`)
      continue
    }
    let dir = designExportBase(a.title)
    for (let n = 2; used.has(dir.toLowerCase()); n++) dir = `${designExportBase(a.title)} ${n}`
    let part: { name: string; data: Buffer }[]
    try {
      const design = !!designDirOf(a.kind, getVersionPath(a.id, a.version))
      if (a.kind === 'html' || a.kind === 'markdown' || design) part = zipEntries(a, a.version, `${root}/${dir}`)
      else {
        const { main } = versionFiles(a, a.version)
        part = [{ name: `${root}/${dir}/${basename(main)}`, data: readFileSync(main) }]
      }
    } catch (err) {
      // An artifact that cannot be packed does not hold up the whole ZIP – it is listed with a reason in the README under "Missing"
      missing.push(`- ${a.title} (v${a.version}): ${(err as Error).message}`)
      continue
    }
    used.add(dir.toLowerCase())
    total += part.reduce((n, e) => n + e.data.length, 0)
    if (total > MAX_TOTAL) throw new Error(t('The project is too large for a ZIP (over 200 MB)'))
    entries.push(...part)
    listed.push(`- ${dir}/ – ${a.title} (v${a.version})`)
  }
  if (!listed.length && !links.length) throw new Error(missing.length ? t("The files of this project's artifacts are missing") : t('The project has no artifacts yet'))
  const date = new Date().toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })
  const readmeText = [`# ${project.name}`, '', t('All artifacts, exported from {product} on {date} (current state of each).', { product: PRODUCT_NAME, date }), '', `## ${t('Artifacts')}`, '', ...listed, ...(links.length ? ['', `## ${t('Links')}`, '', ...links] : []), ...(missing.length ? ['', `## ${t('Missing', undefined, 'readme')}`, '', ...missing] : []), ''].join('\n')
  entries.push({ name: `${root}/README.md`, data: Buffer.from(readmeText) })
  return { name: `${root}.zip`, data: buildZip(entries) }
}

/** Load a page in a hidden window (sandbox, no navigation, no windows). */
async function withPage<T>(a: Artifact, version: number, width: number, height: number, fn: (win: BrowserWindow) => Promise<T>): Promise<T> {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width,
    height,
    enableLargerThanScreen: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, spellcheck: false }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.setAudioMuted(true)
    const limit = new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(t('The page did not load in time'))), 30_000)))
    limit.catch(() => undefined)
    const loading = win.loadURL(`${ARTIFACT_SCHEME}://${encodeURIComponent(a.id)}/@v${version}/`)
    loading.catch(() => undefined)
    await Promise.race([loading, limit])
    await win.webContents.executeJavaScript('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => true)
    await new Promise((r) => setTimeout(r, 500))
    return await fn(win)
  } finally {
    clearTimeout(timer)
    win.destroy()
  }
}

async function pagePdf(a: Artifact, version: number): Promise<Buffer> {
  return withPage(a, version, 1200, 900, (win) => win.webContents.printToPDF({ printBackground: true, margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 } }))
}

async function pagePng(a: Artifact, version: number, scale: 1 | 2): Promise<Buffer> {
  return withPage(a, version, 1280, 900, async (win) => {
    const h = Number(await win.webContents.executeJavaScript('Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)').catch(() => 900))
    // Image height in pixels stays below 16,000 (limit of the image surface)
    const height = Math.max(400, Math.min(Math.floor(16000 / scale), Math.round(h) || 900))
    win.setContentSize(1280, height)
    await new Promise((r) => setTimeout(r, 400))
    return capturePng(win, 1280, height, scale)
  })
}

async function designPngs(a: Artifact, version: number, scale: 1 | 2): Promise<Buffer> {
  const d = readDesign(a.id, version)
  const tmp = mkdtempSync(join(tmpdir(), 'alraune-png-'))
  try {
    const base = designExportBase(a.title)
    const entries: { name: string; data: Buffer }[] = []
    const used = new Set<string>()
    for (const [i, b] of d.manifest.boards.entries()) {
      const file = join(tmp, `${i}.png`)
      await exportBoardPng(a.id, b.id, file, version, scale)
      let name = `${String(i + 1).padStart(2, '0')} ${designExportBase(b.name)}`
      while (used.has(name)) name += ' 2'
      used.add(name)
      entries.push({ name: `${base}/${name}.png`, data: readFileSync(file) })
    }
    if (!entries.length) throw new Error(t('The design has no boards'))
    return buildZip(entries)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Writes the artifact to dest in the requested format. */
export async function writeDownload(artifactId: string, format: DownloadFormat, dest: string, version?: number): Promise<string> {
  const a = requireArtifact(artifactId)
  const v = versionOf(a, version)
  const design = !!designDirOf(a.kind, getVersionPath(a.id, v))
  const model = isModelArtifact(a.kind, getVersionPath(a.id, v))
  if (!downloadOptions(a.kind, design, model).some((o) => o.format === format)) throw new Error(t('This format is not available for this kind'))
  mkdirSync(dirname(dest), { recursive: true })
  if (model) {
    const { main } = versionFiles(a, v)
    const data =
      format === 'step' ? await modelStep(main)
      : format === 'stl' || format === '3mf' ? await modelPrintFile(main, format)
      : format === 'pdf' ? await modelDrawingPdf(main)
      : format === 'png' ? await modelPng(main, 1)
      : readFileSync(main)
    writeFileSync(dest, data)
    return dest
  }
  switch (format) {
    case 'html':
      writeFileSync(dest, selfContainedHtml(a.id, v))
      break
    case 'zip':
      writeFileSync(dest, zipAll(a, v))
      break
    case 'pdf':
      if (design) await exportDesignPdf(a.id, dest, v)
      else writeFileSync(dest, await pagePdf(a, v))
      break
    case 'png':
    case 'png2x': {
      const scale = format === 'png2x' ? 2 : 1
      writeFileSync(dest, design ? await designPngs(a, v, scale) : await pagePng(a, v, scale))
      break
    }
    case 'md':
      writeFileSync(dest, markdownSource(versionFiles(a, v).dir)) // the source itself, unabridged
      break
    case 'original':
      if (v !== a.version) throw new Error(t('The original file is only available for the current version'))
      exportArtifact(a.id, dest)
      break
  }
  return dest
}

/** Suggested file name with extension. */
export function downloadFileName(artifactId: string, format: DownloadFormat, version?: number): string {
  const a = requireArtifact(artifactId)
  const v = versionOf(a, version)
  const opt = downloadOptions(a.kind, !!designDirOf(a.kind, getVersionPath(a.id, v)), isModelArtifact(a.kind, getVersionPath(a.id, v))).find((o) => o.format === format)
  if (format === 'original') {
    const ext = extname(getVersionPath(a.id, v))
    return downloadBaseName(a, v) + ext
  }
  const suffix = format === 'png2x' ? (opt?.ext === 'zip' ? ' (PNG @2x)' : '@2x') : format === 'png' && opt?.ext === 'zip' ? ' (PNG)' : ''
  return `${downloadBaseName(a, v)}${suffix}.${opt?.ext ?? format}`
}

/** Best format for "into the project folder": everything in one, otherwise the original. */
export function bestFormat(artifactId: string): DownloadFormat {
  const a = requireArtifact(artifactId)
  const opts = downloadOptions(a.kind, !!designDirOf(a.kind, a.path), isModelArtifact(a.kind, a.path))
  if (!opts.length) throw new Error(t('Links cannot be downloaded'))
  return opts.some((o) => o.format === 'zip') ? 'zip' : opts[0].format
}

/**
 * Puts the export into the project's folder (subfolder "Exporte") without overwriting anything. Individually shared pieces
 * live in a hidden wrapper: their export goes to where the piece is shown (sync/pieces.ts shownIn).
 */
export async function downloadToProjectFolder(artifactId: string, format?: DownloadFormat, version?: number): Promise<string> {
  const a = requireArtifact(artifactId)
  const hull = hullRow(getRepo(), a.projectId)
  const target = hull ? shownIn(getRepo(), hull) : a.projectId
  // "No project" is only created with the first chat – a received piece can be there earlier
  const project = target === INBOX_PROJECT_ID ? ensureInbox() : getRepo().getProject(target)
  if (!project?.path) throw new Error(t('The project has no working folder'))
  if (!existsSync(project.path)) throw new Error(t('The project folder is not reachable'))
  const f = format ?? bestFormat(artifactId)
  const name = downloadFileName(artifactId, f, version)
  const dir = join(project.path, 'Exporte')
  const ext = extname(name)
  mkdirSync(dir, { recursive: true })
  // Reserve names with "wx": a second click during a slow PDF gets "… 2", nothing is overwritten
  for (let n = 1; ; n++) {
    const dest = n === 1 ? join(dir, name) : join(dir, `${name.slice(0, name.length - ext.length)} ${n}${ext}`)
    try {
      writeFileSync(dest, '', { flag: 'wx' })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST' && n < 500) continue
      throw e
    }
    try {
      return await writeDownload(artifactId, f, dest, version)
    } catch (e) {
      rmSync(dest, { force: true })
      throw e
    }
  }
}

/** Save dialog on the window in the foreground (cancelled: null). Shared by download and live pages. */
export async function askSavePath(title: string, defaultPath: string): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const ext = defaultPath.includes('.') ? defaultPath.slice(defaultPath.lastIndexOf('.') + 1) : ''
  const o: Electron.SaveDialogOptions = { title, defaultPath, ...(ext ? { filters: [{ name: ext.toUpperCase(), extensions: [ext] }] } : {}) }
  const res = win ? await dialog.showSaveDialog(win, o) : await dialog.showSaveDialog(o)
  return res.canceled || !res.filePath ? null : res.filePath
}

/** Save a file from a live page – always via the save dialog, never silently. */
export async function savePageFile(filename: string, data: Uint8Array): Promise<string | null> {
  const dest = await askSavePath(t('Save file from the page'), filename)
  if (!dest) return null
  writeFileSync(dest, data)
  return dest
}
