// Designs (design.json + boards/*.html) show their boards in the overview as scaled-down iframes. In the
// preview WebView this script (after loading, main frame only) makes the overview fit the phone and each board
// tappable: a tap sends the board list to the app, which opens the board large (BoardViewer).
// Macs up to 0.1.88 forbid framing the preview (frame-ancestors 'none'), so the boards stayed white: a board
// frame that stays empty is fetched by the script and shown as srcdoc. Only as a fallback, because srcdoc
// resolves relative paths against the overview instead of boards/.
// The message comes from the page and is checked again in parseBoardMessage – it can only name boards of
// this artifact.

export interface Board {
  src: string
  title: string
  width: number
  height: number
}

export const designOverviewScript = `(function () {
  if (window.__lsBoards) return
  window.__lsBoards = true
  var frames = Array.prototype.slice.call(document.querySelectorAll('iframe[src]')).filter(function (f) {
    return /^boards\\/[A-Za-z0-9._-]+\\.html$/.test(f.getAttribute('src') || '')
  })
  if (!frames.length || !window.ReactNativeWebView) return
  var px = function (v, d) { var n = parseFloat(v); return n > 0 ? n : d }
  var boards = frames.map(function (f) {
    return { src: f.getAttribute('src'), title: f.getAttribute('title') || '', width: px(f.style.width, 390), height: px(f.style.height, 844) }
  })
  if (!document.querySelector('meta[name=viewport]')) {
    var m = document.createElement('meta')
    m.name = 'viewport'
    m.content = 'width=device-width, initial-scale=1'
    document.head.appendChild(m)
  }
  var st = document.createElement('style')
  st.textContent = 'iframe.ls-board{pointer-events:none}'
  document.head.appendChild(st)
  var checks = new Map()
  var io = window.IntersectionObserver ? new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) return
      io.unobserve(en.target)
      setTimeout(checks.get(en.target), 1500)
    })
  }, { rootMargin: '200px' }) : null
  frames.forEach(function (f, i) {
    f.classList.add('ls-board')
    var src = f.getAttribute('src')
    var fallback = function () {
      if (f.srcdoc) return
      var d = null
      try { d = f.contentDocument } catch (e) {}
      if (d && d.body && d.body.childElementCount) return
      fetch(src, { credentials: 'omit' }).then(function (r) { return r.ok ? r.text() : null }).then(function (html) {
        if (html) f.srcdoc = html
      }).catch(function () {})
    }
    f.addEventListener('load', fallback)
    // A blocked frame may have fired load before this script ran (and WebKit may show it as an empty
    // about:blank): check once more a moment after the frame came into view, when lazy frames have loaded
    if (io) io.observe(f)
    else setTimeout(fallback, 1500)
    checks.set(f, fallback)
    var el = (f.closest && f.closest('figure')) || f.parentElement || f
    el.style.cursor = 'pointer'
    el.addEventListener('click', function (e) {
      e.preventDefault()
      window.ReactNativeWebView.postMessage(JSON.stringify({ __lsBoard: 1, index: i, boards: boards }))
    })
  })
})(); true;`

const SRC_RE = /^boards\/[A-Za-z0-9._-]+\.html$/

/** Checked board list from a WebView message, or null if it is not one. */
export function parseBoardMessage(m: unknown): { index: number; boards: Board[] } | null {
  if (!m || typeof m !== 'object') return null
  const o = m as { __lsBoard?: unknown; index?: unknown; boards?: unknown }
  if (o.__lsBoard !== 1 || !Array.isArray(o.boards) || typeof o.index !== 'number') return null
  const boards: Board[] = []
  for (const b of o.boards.slice(0, 500) as unknown[]) {
    const x = (b ?? {}) as { src?: unknown; title?: unknown; width?: unknown; height?: unknown }
    if (typeof x.src !== 'string' || !SRC_RE.test(x.src)) return null
    const size = (v: unknown, d: number) => (typeof v === 'number' && v > 0 && v < 10_000 ? v : d)
    boards.push({ src: x.src, title: typeof x.title === 'string' ? x.title.slice(0, 200) : '', width: size(x.width, 390), height: size(x.height, 844) })
  }
  if (!boards.length || !Number.isInteger(o.index) || o.index < 0 || o.index >= boards.length) return null
  return { index: o.index, boards }
}

/** Board page at its own width; the phone scales it to fit and allows pinch zoom. */
export function boardViewportScript(width: number): string {
  return `(function () {
  var set = function () {
    var m = document.querySelector('meta[name=viewport]') || document.createElement('meta')
    m.name = 'viewport'
    m.content = 'width=${Math.round(width)}, user-scalable=yes, maximum-scale=5'
    if (!m.parentNode) (document.head || document.documentElement).appendChild(m)
  }
  set()
  document.addEventListener('DOMContentLoaded', set)
})(); true;`
}
