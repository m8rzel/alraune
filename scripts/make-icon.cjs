// Baut das macOS-App-Icon aus dem Zeichen K1 (Pfade aus src/shared/brand.ts; Quelle build/brand/konrad-k1.svg).
// Aufruf: npx electron scripts/make-icon.cjs  → build/icon.icns, build/icon.png (1024), build/brand/*.png
// Kachel nach macOS-Raster: 824 px Fläche auf 1024 px, Eckenradius 27/120 der Kachel, leichter Schatten.
// Dunkel (Standard): Fläche #111113, Knoten weiß, auf 0.6 um die Mitte skaliert. Hell: weiße Fläche, Knoten #111113, 0.66.
// Bei 16 px (0.82) und 32 px (0.7) wird der Knoten optisch größer gezogen, damit er lesbar bleibt.
const { app, BrowserWindow } = require('electron')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const brand = fs.readFileSync(path.join(root, 'src/shared/brand.ts'), 'utf8')
const list = (name) => [...brand.split(`export const ${name}`)[1].split('= [')[1].split(']')[0].matchAll(/'([^']+)'/g)].map((m) => m[1])
const [loop, ...gaps] = list('MARK_PATHS')
const over = list('MARK_OVER_INK')
if (gaps.length !== 3 || over.length !== 3) throw new Error('Pfade in brand.ts nicht gefunden')
const INK = '#111113'

function knot(ink, halo) {
  const line = (d, color, w, butt) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}"${butt ? ' stroke-linecap="butt"' : ''} stroke-linejoin="round"/>`
  return [line(loop, ink, 11, false), ...gaps.map((d) => line(d, halo, 20, true)), ...over.map((d) => line(d, ink, 11, true))].join('')
}

/** Icon-SVG auf 1024er-Fläche. */
function iconSvg({ dark = true, scale = dark ? 0.6 : 0.66, shadow = true } = {}) {
  const tile = dark ? INK : '#FFFFFF'
  const ink = dark ? '#FFFFFF' : INK
  const k = 824 / 120
  // Kachel-Koordinaten (0..120) → Bild: 100 + u·k. Knoten: 60 + (x − 60)·s, 60 + (y − 61)·s
  const t = `translate(100 100) scale(${k}) translate(60 60) scale(${scale}) translate(-60 -61)`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000" flood-opacity="0.28"/></filter></defs>
<rect x="100" y="100" width="824" height="824" rx="${(27 * k).toFixed(1)}" fill="${tile}"${shadow ? ' filter="url(#s)"' : ''}${dark ? '' : ' stroke="#E4E2DD" stroke-width="2"'}/>
<g transform="${t}">${knot(ink, tile)}</g></svg>`
}

async function render(win, svg, px) {
  const html = `<html><body style="margin:0;background:transparent">${svg.replace('width="1024" height="1024"', `width="${px}" height="${px}"`)}</body></html>`
  await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
  await new Promise((r) => setTimeout(r, 120))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: px, height: px })
  return img.resize({ width: px, height: px, quality: 'best' }).toPNG()
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } })
  const set = path.join(root, 'build/brand/icon.iconset')
  fs.rmSync(set, { recursive: true, force: true })
  fs.mkdirSync(set, { recursive: true })
  for (const base of [16, 32, 128, 256, 512]) {
    for (const mul of [1, 2]) {
      const px = base * mul
      const scale = px === 16 ? 0.82 : px === 32 && mul === 1 ? 0.7 : 0.6
      const png = await render(win, iconSvg({ scale, shadow: px >= 64 }), px)
      fs.writeFileSync(path.join(set, `icon_${base}x${base}${mul === 2 ? '@2x' : ''}.png`), png)
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(root, 'build/icon.icns')])
  fs.writeFileSync(path.join(root, 'build/icon.png'), await render(win, iconSvg(), 1024))
  fs.writeFileSync(path.join(root, 'build/brand/konrad-icon-dark.png'), await render(win, iconSvg(), 512))
  fs.writeFileSync(path.join(root, 'build/brand/konrad-icon-light.png'), await render(win, iconSvg({ dark: false }), 512))
  fs.writeFileSync(path.join(root, 'build/brand/konrad-icon-dark.svg'), iconSvg())
  fs.writeFileSync(path.join(root, 'build/brand/konrad-icon-light.svg'), iconSvg({ dark: false }))
  fs.rmSync(set, { recursive: true, force: true })
  console.log('build/icon.icns geschrieben')
  app.quit()
})
