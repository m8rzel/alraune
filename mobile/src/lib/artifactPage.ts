// What the app adds to a page in the full-screen artifact view (main frame only, after loading):
// - every page: reports its background color, so the area behind the header buttons and the clock matches the page,
//   and gets a phone viewport if it has none
// - documents (Markdown): the reading layout of the app instead of the plain page from the Mac – large title, chips
//   with date and project, sections that fold up, tables and code that scroll on their own
// The messages come from the page and are checked again in parsePageMessage.
import type { Palette } from '@/theme/tokens'

export interface DocumentInfo {
  title: string
  /** Chips below the title, e.g. date and project. */
  chips: string[]
  colors: Pick<Palette, 'bg' | 'ink' | 'text2' | 'muted' | 'line' | 'line2' | 'raised' | 'raised2' | 'link' | 'accent' | 'code'>
  isDark: boolean
  /** Headline font as Base64 (TTF); without it the system font is used. */
  font: string | null
  /** Free space at the end so the floating button never covers the last line. */
  bottom: number
}

export const pageColorScript = `(function () {
  if (window.__lsPage) return
  window.__lsPage = true
  if (/^text\\/html/.test(document.contentType) && !document.querySelector('meta[name=viewport]')) {
    var m = document.createElement('meta')
    m.name = 'viewport'
    m.content = 'width=device-width'
    ;(document.head || document.documentElement).appendChild(m)
  }
  var last = ''
  var clear = function (v) { return !v || v === 'transparent' || /,\\s*0\\)$/.test(v) }
  var send = function () {
    var root = document.documentElement
    if (!document.body) return
    var bg = getComputedStyle(root).backgroundColor
    if (clear(bg)) bg = getComputedStyle(document.body).backgroundColor
    if (clear(bg)) {
      var theme = document.querySelector('meta[name=theme-color]')
      var probe = document.createElement('i')
      probe.style.cssText = 'position:absolute;visibility:hidden;background-color:Canvas'
      if (theme && theme.content) probe.style.backgroundColor = theme.content
      root.appendChild(probe)
      bg = getComputedStyle(probe).backgroundColor
      probe.remove()
    }
    if (bg === last) return
    last = bg
    window.ReactNativeWebView.postMessage(JSON.stringify({ __lsPage: 1, bg: bg }))
  }
  send()
  window.addEventListener('load', send)
  setTimeout(send, 600)
  setTimeout(send, 2000)
  if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', send)
  var watch = new MutationObserver(function () { setTimeout(send, 350) })
  var opts = { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] }
  watch.observe(document.documentElement, opts)
  if (document.body) watch.observe(document.body, opts)
})(); true;`

/** Checked background color (#rrggbb) from a WebView message, or null if it is not one. */
export function parsePageMessage(m: unknown): string | null {
  if (!m || typeof m !== 'object') return null
  const o = m as { __lsPage?: unknown; bg?: unknown }
  if (o.__lsPage !== 1 || typeof o.bg !== 'string') return null
  const rgb = /^rgba?\((\d{1,3}), ?(\d{1,3}), ?(\d{1,3})(?:, ?[\d.]+)?\)$/.exec(o.bg)
  if (!rgb) return null
  return `#${rgb.slice(1, 4).map((v) => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('')}`
}

/** Is light text (status bar) needed on this #rrggbb color? */
export function isDarkColor(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16)
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 140
}

const documentCss = (d: DocumentInfo) => `
${d.font ? `@font-face{font-family:"LS Display";font-weight:600;src:url(data:font/ttf;base64,${d.font})}` : ''}
:root{color-scheme:${d.isDark ? 'dark' : 'light'};--display:"LS Display",-apple-system,system-ui,sans-serif}
html{background:${d.colors.bg};-webkit-text-size-adjust:100%}
body{font:17px/1.6 -apple-system,system-ui,sans-serif;color:${d.colors.ink};background:${d.colors.bg};max-width:none;margin:0;padding:14px 20px ${d.bottom}px;overflow-wrap:break-word;overflow-x:hidden}
h1,h2,h3,h4,h5,h6{font-family:var(--display);font-weight:600;color:${d.colors.ink};letter-spacing:-.015em;text-wrap:balance}
h1{font-size:31px;line-height:1.18;margin:0 0 16px}
h2{font-size:23px;line-height:1.28;margin:0}
h3{font-size:19px;line-height:1.35;margin:26px 0 8px}
h4,h5,h6{font-size:17px;line-height:1.4;margin:22px 0 6px}
p{margin:0 0 14px}
a{color:${d.colors.link};text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
ul,ol{margin:0 0 14px;padding-left:24px}li{margin:0 0 7px}li>ul,li>ol{margin:7px 0 0}li>p{margin:0 0 7px}
li:has(>input[type=checkbox]){list-style:none;margin-left:-24px}
input[type=checkbox]{width:18px;height:18px;margin:0 8px 0 0;vertical-align:-3px;accent-color:${d.colors.accent};opacity:1}
hr{border:0;border-top:1px solid ${d.colors.line};margin:28px 0}
img,video{max-width:100%;height:auto;border-radius:12px}
blockquote{margin:0 0 14px;padding:2px 0 2px 16px;border-left:3px solid ${d.colors.line2};color:${d.colors.text2}}
blockquote>:last-child{margin-bottom:0}
code{font:.86em/1.5 ui-monospace,Menlo,monospace;background:${d.colors.code};border-radius:6px;padding:2px 5px}
pre{margin:0 0 16px;padding:14px 16px;border-radius:14px;background:${d.colors.code};overflow-x:auto;-webkit-overflow-scrolling:touch}
pre code{font-size:13.5px;line-height:1.55;background:none;padding:0;overflow-wrap:normal}
.ls-chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 30px}
.ls-chips span{font-size:14px;line-height:1.35;padding:4px 11px;border-radius:14px;background:${d.colors.raised2};color:${d.colors.text2}}
.ls-table{margin:4px -20px 18px;padding:0 20px;overflow-x:auto;-webkit-overflow-scrolling:touch}
.ls-table table{border-collapse:separate;border-spacing:0;min-width:100%;border:1px solid ${d.colors.line};border-radius:12px;overflow:hidden;font-size:15.5px;line-height:1.45}
.ls-table th,.ls-table td{border:0;border-left:1px solid ${d.colors.line};border-top:1px solid ${d.colors.line};padding:10px 12px;text-align:left;vertical-align:top;min-width:78px;overflow-wrap:normal}
.ls-table th:first-child,.ls-table td:first-child{border-left:0}.ls-table thead tr:first-child th{border-top:0}
.ls-table th{font-weight:500;color:${d.colors.muted};background:${d.colors.raised}}
.ls-table [align=right]{text-align:right;font-variant-numeric:tabular-nums}.ls-table [align=center]{text-align:center}
h2.ls-head{margin:30px -8px 0;padding:8px 40px 8px 8px;border-radius:12px;position:relative;cursor:pointer;-webkit-tap-highlight-color:transparent}
h2.ls-head:active{background:${d.colors.raised}}
h2.ls-head::after{content:"";position:absolute;right:14px;top:50%;width:8px;height:8px;margin-top:-7px;border:solid ${d.colors.muted};border-width:0 1.8px 1.8px 0;transform:rotate(45deg);transition:transform .18s}
h2.ls-head[aria-expanded=false]::after{transform:rotate(-45deg);margin-top:-5px}
.ls-section{padding-top:6px}.ls-section[hidden]{display:none}.ls-section>:first-child{margin-top:0}
@media (prefers-reduced-motion:reduce){h2.ls-head::after{transition:none}}
`

/** Reading layout for a Markdown document. Calling it again (theme, font) only replaces colors and font. */
export function documentScript(d: DocumentInfo): string {
  return `(function () {
  var css = ${JSON.stringify(documentCss(d))}
  var st = document.getElementById('ls-document')
  if (st) { st.textContent = css; return }
  st = document.createElement('style')
  st.id = 'ls-document'
  st.textContent = css
  document.head.appendChild(st)
  var body = document.body
  var h1 = body.firstElementChild
  if (!h1 || h1.tagName !== 'H1') {
    h1 = document.createElement('h1')
    h1.textContent = ${JSON.stringify(d.title)}
    body.insertBefore(h1, body.firstChild)
  }
  var chips = ${JSON.stringify(d.chips)}
  if (chips.length) {
    var row = document.createElement('div')
    row.className = 'ls-chips'
    chips.forEach(function (c) { var s = document.createElement('span'); s.textContent = c; row.appendChild(s) })
    h1.after(row)
  }
  document.querySelectorAll('table').forEach(function (t) {
    var w = document.createElement('div')
    w.className = 'ls-table'
    t.before(w)
    w.appendChild(t)
  })
  // Sections: everything after an h2 up to the next h1/h2
  Array.prototype.filter.call(body.children, function (e) { return e.tagName === 'H2' }).forEach(function (h, i) {
    var sec = document.createElement('div')
    sec.className = 'ls-section'
    sec.id = 'ls-section-' + i
    var n = h.nextSibling
    while (n && !/^H[12]$/.test(n.nodeName)) { var next = n.nextSibling; sec.appendChild(n); n = next }
    if (!sec.childElementCount) { h.after(sec); return }
    h.after(sec)
    h.classList.add('ls-head')
    h.setAttribute('role', 'button')
    h.setAttribute('tabindex', '0')
    h.setAttribute('aria-controls', sec.id)
    h.setAttribute('aria-expanded', 'true')
    h.addEventListener('click', function (e) {
      if (e.target.closest('a') || String(getSelection())) return
      sec.hidden = !sec.hidden
      h.setAttribute('aria-expanded', String(!sec.hidden))
    })
  })
  // Jump marks (footnotes) into a folded section open it first
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="#"]')
    var target = a && document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)))
    var sec = target && target.closest('.ls-section[hidden]')
    if (sec) { sec.hidden = false; sec.previousElementSibling.setAttribute('aria-expanded', 'true') }
  }, true)
})(); true;`
}

/** Pictures: centered on the app background instead of at the top left on white. */
export function imageScript(bg: string): string {
  return `(function () {
  var st = document.createElement('style')
  st.textContent = 'html,body{margin:0;min-height:100%;background:${bg}}body{min-height:100vh;display:flex;align-items:center;justify-content:center}img{max-width:100%;height:auto}'
  ;(document.head || document.documentElement).appendChild(st)
})(); true;`
}
