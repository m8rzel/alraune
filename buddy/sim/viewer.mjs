// The buddy in the browser, without a device (buddy/README.md):
//   node buddy/sim/viewer.mjs --demo             made-up content, scenes to click through
//   node buddy/sim/viewer.mjs --socket /tmp/b    for a test instance of the app: LEITSTAND_TEST=1 LEITSTAND_BUDDY_SOCKET=/tmp/b
// Options: --small (2.8" display), --port 4790, --no-mic, --key-file <path> (remembers the pairing)
import { createServer } from 'node:http'
import { createServer as createSocket } from 'node:net'
import { rmSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { SimDevice } from './device.mjs'

const { values: o } = parseArgs({ options: { demo: { type: 'boolean' }, socket: { type: 'string' }, port: { type: 'string', default: '4790' }, 'no-mic': { type: 'boolean' }, 'key-file': { type: 'string' }, small: { type: 'boolean' } } })
if (!o.demo && !o.socket) {
  console.error('Either --demo or --socket <path>')
  process.exit(1)
}
const device = new SimDevice({ mic: !o['no-mic'], keyFile: o['key-file'], target: o.small ? 'sim240' : 'sim' })
device.onExit = () => process.exit(1)
const scenes = {}
let session = null

if (o.demo) {
  const { demoHost, DEMO } = await import('./demo.mjs')
  session = demoHost(device, (m) => {
    if (m.t === 'talk') session.send({ t: 'voice', phase: 'listen' })
    if (m.t === 'talk_end') setTimeout(() => session.send({ t: 'voice', phase: 'confirm', k: 'v1', text: 'Bau auf der Startseite einen Kalender ein, der die nächsten drei Termine zeigt.', n: 'Webshop' }), 900)
    if (m.t === 'talk_send') session.send({ t: 'voice', phase: 'sent', n: 'Webshop' })
    if (m.t === 'answer') session.send({ t: 'result', k: m.k, ok: true, text: 'Beantwortet' })
    if (m.t === 'answer' || m.t === 'later') session.send({ t: 'nocard' })
    if (m.t === 'cards') session.send(DEMO.question)
  })
  const mood = (m, x = {}) => () => {
    for (const k of ['projects', 'limits']) session.send(DEMO[k])
    session.send({ ...DEMO.state, mood: m, ...x })
  }
  Object.assign(scenes, {
    Koppeln: () => session.startPairing(),
    Schläft: mood('sleep', { run: 0, done: 0, threads: [] }),
    Ruhe: mood('idle', { run: 0, done: 0, threads: [] }),
    Arbeitet: mood('work'),
    Jubelt: mood('cheer', { run: 0 }),
    Winkt: mood('wave', { wait: 1 }),
    Freigabe: () => session.send(DEMO.permission),
    Frage: () => session.send(DEMO.question),
    'Nur am Mac': () => session.send(DEMO.onMac)
  })
  setTimeout(() => session.hello(), 200)
  setInterval(() => (session.tick(), session.send({ t: 'ping' })), 5000)
} else {
  rmSync(o.socket, { force: true })
  createSocket((s) => {
    s.setEncoding('utf8')
    device.onLine = (l) => s.write(l)
    s.on('data', (d) => device.write(d))
    s.on('error', () => {})
  }).listen(o.socket)
  process.on('exit', () => rmSync(o.socket, { force: true }))
}

const page = `<!doctype html><meta charset="utf-8"><title>Buddy</title><style>
body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:20px;background:#f5f5f6;font:14px system-ui;color:#111113}
#case{background:#111113;padding:22px 18px 30px;border-radius:26px;box-shadow:0 18px 50px #0003;position:relative}
img{display:block;width:340px;height:auto;image-rendering:auto;touch-action:none;user-select:none;border-radius:4px;transition:filter .3s}
#led{position:absolute;bottom:10px;left:50%;width:10px;height:10px;border-radius:9px;background:#222}
#bar{display:flex;flex-wrap:wrap;gap:6px;max-width:480px;justify-content:center}button,input{font:inherit;padding:6px 11px;border:1px solid #d5d5da;border-radius:8px;background:#fff}
</style><div id=case><img id=s draggable=false><div id=led></div></div><div id=bar>${Object.keys(scenes)
  .map((k) => `<button data-s="${k}">${k}</button>`)
  .join('')}${o.demo ? '<input id=code placeholder="Code vom Display" size=16>' : ''}</div><script>
const s=document.getElementById('s'),post=(u)=>fetch(u,{method:'POST'});let down=false
const at=e=>{const r=s.getBoundingClientRect();return Math.round((e.clientX-r.x)*240/r.width)+'/'+Math.round((e.clientY-r.y)*240/r.width)}
s.onpointerdown=e=>{down=true;s.setPointerCapture(e.pointerId);post('/touch/down/'+at(e))}
s.onpointermove=e=>{if(down)post('/touch/move/'+at(e))};s.onpointerup=e=>{down=false;post('/touch/up/'+at(e))}
document.querySelectorAll('[data-s]').forEach(b=>b.onclick=()=>post('/scene/'+encodeURIComponent(b.dataset.s)))
const c=document.getElementById('code');if(c)c.oninput=()=>{if(/^\\d{6}$/.test(c.value)){post('/code/'+c.value);c.value=''}}
async function loop(){try{const r=await fetch('/frame');const[l,b]=r.headers.get('x-light').split('|');const u=URL.createObjectURL(await r.blob());await new Promise(d=>{s.onload=d;s.src=u});URL.revokeObjectURL(u)
document.getElementById('led').style.background=l==='0,0,0'?'#222':'rgb('+l.split(',').map(v=>Math.min(255,v*3))+')';s.style.filter='brightness('+(0.35+0.65*b/100)+')'}catch{await new Promise(d=>setTimeout(d,500))}setTimeout(loop,40)}loop()</script>`

const port = Number(o.port)
createServer(async (req, res) => {
  // Only this page may operate it, not a website open in the same browser
  const host = `127.0.0.1:${port}`
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) return void res.writeHead(403).end()
  const [, what, ...rest] = decodeURIComponent(req.url ?? '/').split('/')
  if (req.method === 'POST') {
    if (what === 'touch' && ['down', 'move', 'up'].includes(rest[0])) device.touch(rest[0], Number(rest[1]) || 0, Number(rest[2]) || 0)
    else if (what === 'scene') scenes[rest[0]]?.()
    else if (what === 'code') session?.enterCode(rest[0])
    return void res.end()
  }
  if (what === 'frame') {
    const png = await device.png()
    const l = await device.light()
    return void res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-light': `${l.r},${l.g},${l.b}|${l.brightness}` }).end(png)
  }
  res.writeHead(200, { 'content-type': 'text/html' }).end(page)
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`))
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => (device.close(), process.exit(0)))
