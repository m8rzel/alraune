// Builds the App Store pictures (1320 × 2868) from real app screens in shots/<language>/ and the words in texts/slides.json.
// PLAYWRIGHT_PATH=<folder of the playwright package> CHROMIUM=<its chrome-headless-shell, if not found> node store/render.mjs [en-US/home]
// Result: dist/store/<language>/01-….png
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const data = (file, type) => `data:${type};base64,${readFileSync(file).toString('base64')}`
const font = (path) => data(join(here, '../node_modules/@expo-google-fonts', path), 'font/ttf')
const slides = JSON.parse(readFileSync(join(here, 'texts/slides.json')))

const LOOKS = {
  light: { bg: '#F0F0F2', ink: '#111113', sub: '#5F5F67' },
  dark: { bg: '#111113', ink: '#FFFFFF', sub: '#A3A3AB' },
  blue: { bg: '#3E63FF', ink: '#FFFFFF', sub: '#E6EBFF' },
  lavender: { bg: '#DCD3FA', ink: '#111113', sub: '#4B4560' }
}

const html = (s, l, shot) => {
  const k = LOOKS[s.look]
  return `<meta charset=utf-8><style>
@font-face{font-family:SG;src:url(${font('space-grotesk/500Medium/SpaceGrotesk_500Medium.ttf')})}
@font-face{font-family:IN;src:url(${font('inter/500Medium/Inter_500Medium.ttf')})}
*{margin:0;box-sizing:border-box}body{width:1320px;height:2868px;overflow:hidden;background:${k.bg};position:relative}
.t{position:absolute;inset:130px 90px auto;text-align:center}
h1{font:500 124px/1.04 SG;letter-spacing:-.035em;color:${k.ink};text-wrap:balance}
p{font:500 50px/1.36 IN;letter-spacing:-.012em;color:${k.sub};margin:34px auto 0;max-width:1040px;text-wrap:balance}
.ph{position:absolute;left:70px;top:690px;width:1180px;padding:24px;border-radius:192px;background:#0b0b0d;box-shadow:0 0 0 3px #47474f,0 50px 110px rgba(10,10,30,.28)}
canvas{display:block;width:1132px;border-radius:168px}</style>
<div class=t><h1>${s[l].title}</h1><p>${s[l].sub}</p></div><div class=ph><canvas></canvas></div><img hidden src="${shot}">`
}

// The simulator shows its own clock and no signal: redraw the status bar the usual way (full signal; afternoon, to match the greeting).
const drawScreen = async (clock) => {
  const img = document.querySelector('img')
  await img.decode()
  await document.fonts.load('500 40px IN')
  const c = document.querySelector('canvas'), g = c.getContext('2d')
  const u = img.width / 402
  c.width = img.width; c.height = img.height
  g.drawImage(img, 0, 0)
  const [r, gr, b] = g.getImageData(Math.round(20 * u), Math.round(54 * u), 1, 1).data
  for (const [x, w] of [[44, 74], [270, 100]]) g.drawImage(img, x * u, 54 * u, w * u, 1, x * u, 16 * u, w * u, 36 * u)
  // The island is missing in some captures
  g.fillStyle = '#000'; g.beginPath(); g.roundRect(153.5 * u, 14 * u, 95 * u, 36.7 * u, 18.35 * u); g.fill()
  g.fillStyle = r + gr + b > 380 ? '#000' : '#fff'
  g.font = `600 ${17 * u}px -apple-system, IN`; g.textAlign = 'center'; g.textBaseline = 'middle'
  g.fillText(clock, 81 * u, 33 * u)
  const box = (x, y, w, h, rad) => { g.beginPath(); g.roundRect(x * u, y * u, w * u, h * u, rad * u); g.fill() }
  ;[4, 6.2, 9, 12].forEach((h, i) => box(284 + i * 4.6, 38.5 - h, 3.1, h, 0.9))
  const x = 315.5 * u, y = 38 * u
  g.lineCap = 'butt'; g.strokeStyle = g.fillStyle; g.lineWidth = 2.5 * u
  for (const rad of [10.6, 6.6]) { g.beginPath(); g.arc(x, y, rad * u, -Math.PI * 0.76, -Math.PI * 0.24); g.stroke() }
  g.beginPath(); g.moveTo(x, y); g.arc(x, y, 3.8 * u, -Math.PI * 0.76, -Math.PI * 0.24); g.fill()
  box(330.5, 26.5, 24, 12, 3.8); g.globalAlpha = 0.45; box(355.4, 30.4, 1.5, 4.4, 0.7)
}

const only = process.argv[2]
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })
try {
  const page = await browser.newPage({ viewport: { width: 1320, height: 2868 } })
  for (const l of ['de-DE', 'en-US']) {
    mkdirSync(join(here, '../dist/store', l), { recursive: true })
    for (const [i, s] of slides.entries()) {
      if (only && !`${l}/${s.id}`.includes(only)) continue
      await page.setContent(html(s, l, data(join(here, 'shots', l, `${s.shot}.png`), 'image/png')))
      await page.evaluate(drawScreen, l === 'de-DE' ? '14:41' : '2:41')
      await page.evaluate(() => document.fonts.ready)
      const out = join(here, '../dist/store', l, `${String(i + 1).padStart(2, '0')}-${s.id}.png`)
      writeFileSync(out, await page.screenshot({ type: 'png' }))
      console.log(out.slice(out.indexOf('dist/')))
    }
  }
} finally { await browser.close() }
