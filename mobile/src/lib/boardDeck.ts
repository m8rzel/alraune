// The page behind BoardViewer: the boards of a design side by side like photos. Every board is a frame in its own size
// (so vh and vw are right), scaled to fit; the web view zooms the whole page, so a board stays sharp at any zoom.
// Swiping turns to the next board while nothing is zoomed, except where the board itself scrolls or drags sideways.
// Only files of the same preview load. The messages are checked again in parseDeckMessage.
import type { Board } from './designBoards'
import { doubleTapSource, zoomAtSource } from './webZoom'

export interface DeckArea {
  width: number
  height: number
}

/** Free space around a board */
const MARGIN = 12

/** Where a board lies in the area: as large as possible, centered. */
export function boardFit(b: Pick<Board, 'width' | 'height'>, area: DeckArea): { scale: number; left: number; top: number; width: number; height: number } {
  const scale = Math.max(0.01, Math.min((area.width - 2 * MARGIN) / b.width, (area.height - 2 * MARGIN) / b.height))
  const width = b.width * scale
  const height = b.height * scale
  return { scale, left: (area.width - width) / 2, top: (area.height - height) / 2, width, height }
}

export type DeckMessage = { type: 'index'; index: number } | { type: 'loaded'; index: number } | { type: 'failed'; index: number }

/** Checked message of the deck page, or null. */
export function parseDeckMessage(m: unknown, count: number): DeckMessage | null {
  if (!m || typeof m !== 'object') return null
  const o = m as { __lsDeck?: unknown; type?: unknown; index?: unknown }
  if (o.__lsDeck !== 1 || typeof o.index !== 'number' || !Number.isInteger(o.index) || o.index < 0 || o.index >= count) return null
  return o.type === 'index' || o.type === 'loaded' || o.type === 'failed' ? { type: o.type, index: o.index } : null
}

/** Shows board `index` from the app's buttons. */
export const deckGoScript = (index: number): string => `window.__lsDeckGo && window.__lsDeckGo(${Math.round(index)}); true;`

const inline = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c')

/**
 * The boards share the origin of this page, so it must not be able to do more than they are: it reaches the preview and
 * nothing else. Boards in frames follow the rules the Mac sends; those shown as srcdoc also follow these.
 */
const deckCsp = (prefix: string): string =>
  `default-src 'none'; script-src 'unsafe-inline' ${prefix}; style-src 'unsafe-inline' ${prefix}; img-src data: blob: ${prefix}; font-src data: ${prefix}; media-src data: blob: ${prefix}; connect-src ${prefix}; frame-src ${prefix}`

export function deckPage(boards: Board[], index: number, prefix: string, area: DeckArea, colors: { bg: string; line: string }): string {
  const slides = boards.map((b) => ({ src: b.src, w: b.width, h: b.height, ...boardFit(b, area) }))
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=10">
<meta http-equiv="Content-Security-Policy" content="${deckCsp(prefix)}">
<style>
html,body{margin:0;height:100%;overflow:hidden;background:${colors.bg};-webkit-user-select:none;user-select:none}
.slide{position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden}
.tile{position:absolute;overflow:hidden;border-radius:14px;background:#fff;box-shadow:0 0 0 1px ${colors.line}}
iframe{border:0;display:block;transform-origin:0 0}
</style></head><body><script>
(function () {
  var width = ${area.width}, slides = ${inline(slides)}, prefix = ${inline(prefix)}, cur = ${Math.round(index)}
  ${zoomAtSource}
  // This page itself never starts zoomed; touches in the frames do not reach it
  lsBase = 1
  ${doubleTapSource}
  var post = function (type, i) {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ __lsDeck: 1, type: type, index: i }))
  }
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches
  var made = {}
  var docOf = function (f) { try { return f.contentDocument } catch (e) { return null } }

  // Links between boards read "boards/x.html", relative to the design, so from a board they point to boards/boards/x.html
  var boardAt = function (url) {
    if (String(url).indexOf(prefix) !== 0) return -1
    var m = /^(?:boards\\/){1,2}([A-Za-z0-9._-]+\\.html)(?:[?#].*)?$/.exec(String(url).slice(prefix.length))
    if (!m) return -1
    for (var i = 0; i < slides.length; i++) if (slides[i].src === 'boards/' + m[1]) return i
    return -1
  }

  var make = function (i) {
    if (made[i] || !slides[i]) return
    var s = slides[i]
    var el = document.createElement('div')
    el.className = 'slide'
    el.innerHTML = '<div class="tile"><iframe></iframe></div>'
    var tile = el.firstChild, f = tile.firstChild
    tile.style.cssText = 'left:' + s.left + 'px;top:' + s.top + 'px;width:' + s.width + 'px;height:' + s.height + 'px'
    f.style.cssText = 'width:' + s.w + 'px;height:' + s.h + 'px;transform:scale(' + s.scale + ')'
    var m = made[i] = { el: el, frame: f, state: '' }
    place(i)
    var fail = function () {
      m.state = 'failed'
      if (i === cur) post('failed', i)
    }
    // Macs up to 0.1.88 forbid framing the preview: fetch the board and show it as srcdoc, with the rules of its answer
    var fallback = function () {
      m.fallback = true
      fetch(prefix + s.src, { credentials: 'omit' }).then(function (r) {
        if (!r.ok) throw new Error()
        return r.text().then(function (html) {
          var csp = (r.headers.get('content-security-policy') || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
          var type = /^\\s*<!doctype[^>]*>/i.exec(html)
          var top = type ? type[0] : ''
          f.srcdoc = top + '<base href="' + prefix + 'boards/">' + (csp ? '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' : '') + html.slice(top.length)
        })
      }).catch(fail)
    }
    f.addEventListener('load', function () {
      if (made[i] !== m) return
      var d = docOf(f)
      if (!d || !d.body || (d.URL === 'about:blank' && !m.fallback)) return m.fallback ? fail() : fallback()
      var there = boardAt(d.URL)
      if (there >= 0 && there !== i) {
        // The board moved on by script. Out of sight that waits until somebody turns to it (settle)
        if (i !== cur) { m.moved = true; return }
        drop(i)
        go(there)
        return
      }
      // Errors of the Mac (expired, not found) are plain text
      if (d.contentType !== 'text/html') return fail()
      m.state = 'loaded'
      listen(d, f, s)
      if (i === cur) post('loaded', i)
    })
    // A Mac that does not answer: some web views never say so
    setTimeout(function () { if (made[i] === m && !m.state && !m.moved) fail() }, 25000)
    f.src = prefix + s.src
    document.body.appendChild(el)
  }
  var drop = function (i) {
    if (!made[i]) return
    made[i].el.remove()
    delete made[i]
  }
  // At rest there is no transform: a layer of its own would be drawn once and only enlarged by the zoom
  var place = function (i) {
    var el = made[i].el
    el.style.transition = 'none'
    el.style.transform = i === cur ? 'none' : 'translateX(' + (i < cur ? -110 : 110) + '%)'
    el.style.visibility = i === cur ? 'visible' : 'hidden'
  }
  var settle = function () {
    if (made[cur] && made[cur].moved) drop(cur)
    Object.keys(made).forEach(function (k) {
      var i = Number(k)
      if (Math.abs(i - cur) > 1) drop(i)
      else place(i)
    })
    make(cur)
    make(cur + 1)
    make(cur - 1)
  }

  var drag = function (dx) {
    ;[cur - 1, cur, cur + 1].forEach(function (i) {
      if (!made[i]) return
      var st = made[i].el.style
      st.transition = 'none'
      st.visibility = 'visible'
      st.transform = 'translateX(' + ((i - cur) * width + dx) + 'px)'
    })
  }
  var timer = 0
  var finish = function () {
    clearTimeout(timer)
    timer = 0
    settle()
  }
  var go = function (to) {
    if (timer) finish()
    if (to < 0 || to >= slides.length) return
    if (to !== cur) {
      var near = Math.abs(to - cur) === 1
      make(to)
      if (!near) made[to].el.style.transform = 'translateX(' + (to < cur ? -110 : 110) + '%)'
      var from = cur
      cur = to
      post('index', cur)
      if (made[cur].state) post(made[cur].state, cur)
      if (calm || !near || !made[from]) return settle()
      if (made[from].el.style.transform === 'none') { cur = from; drag(0); cur = to }
      made[from].el.getBoundingClientRect()
    }
    ;[cur - 1, cur, cur + 1].forEach(function (i) {
      if (!made[i]) return
      made[i].el.style.transition = calm ? 'none' : 'transform .26s cubic-bezier(.2,.8,.3,1)'
      made[i].el.style.transform = 'translateX(' + (i - cur) * width + 'px)'
    })
    timer = setTimeout(finish, calm ? 0 : 280)
  }
  // From a button or a link: back to the whole board first
  var turn = function (to) {
    if (to === cur || !slides[to]) return
    if (!lsZoomed()) return go(to)
    lsZoomAt(width / 2, innerHeight / 2)
    setTimeout(function () { go(to) }, 300)
  }
  window.__lsDeckGo = turn

  // The board scrolls or drags sideways itself here
  var sideways = function (el, win, left) {
    if (!el || !el.closest) return false
    if (el.closest('input,textarea,select,canvas,video,audio,[contenteditable=""],[contenteditable=true],[role=slider],[draggable=true]')) return true
    for (var e = el; e; e = e.parentElement) {
      var c = win.getComputedStyle(e)
      if (/^(none|pan-y)/.test(c.touchAction)) return true
      var body = el.ownerDocument.body
      var page = !e.parentElement && !/hidden|clip/.test(c.overflowX + (body ? win.getComputedStyle(body).overflowX : ''))
      if (e.scrollWidth > e.clientWidth + 1 && (/auto|scroll/.test(c.overflowX) || page)) {
        if (left ? e.scrollLeft > 0 : e.scrollLeft + e.clientWidth < e.scrollWidth - 1) return true
      }
    }
    return false
  }
  function listen(doc, frame, s) {
    var win = doc.defaultView
    // Coordinates of the frame in the page
    var at = function (x, y) { return frame ? { x: s.left + x * s.scale, y: s.top + y * s.scale } : { x: x, y: y } }
    lsDoubleTap(doc, function (x, y) { var p = at(x, y); lsZoomAt(p.x, p.y) })
    var st = null
    doc.addEventListener('touchstart', function (e) {
      if (timer) finish()
      if (e.touches.length !== 1 || lsZoomed()) {
        if (st && st.on) go(cur)
        st = null
        return
      }
      // On the screen: the frame itself moves along with the finger
      var p = e.touches[0]
      st = { x: p.screenX, y: p.screenY, dx: 0, on: false, time: Date.now(), target: e.target }
    }, { passive: true })
    doc.addEventListener('touchmove', function (e) {
      if (!st || e.touches.length !== 1) return
      var dx = e.touches[0].screenX - st.x, dy = e.touches[0].screenY - st.y
      if (!st.on) {
        var far = Math.hypot(dx, dy)
        if (far < 1) return
        if (Math.abs(dx) < Math.abs(dy) * 1.3 || e.defaultPrevented || !e.cancelable || sideways(st.target, win, dx > 0)) {
          // The first pixels of a finger point anywhere
          if (far >= 8 || !e.cancelable) st = null
          return
        }
        // iOS lets a page take over a movement only at its beginning
        e.preventDefault()
        if (far < 8) return
        st.on = true
      }
      e.preventDefault()
      // At the first and last board it gives only a little
      st.dx = (dx > 0 ? cur === 0 : cur === slides.length - 1) ? dx / 4 : dx
      drag(st.dx)
    }, { passive: false })
    var end = function (e) {
      var was = st
      st = null
      if (!was || !was.on) return
      var fast = Math.abs(was.dx) / Math.max(1, Date.now() - was.time) > 0.35 && Math.abs(was.dx) > 24
      var next = e.type === 'touchend' && (fast || Math.abs(was.dx) > width / 3)
      var to = next ? cur + (was.dx < 0 ? 1 : -1) : cur
      go(slides[to] ? to : cur)
    }
    doc.addEventListener('touchend', end)
    doc.addEventListener('touchcancel', end)
    if (frame) doc.addEventListener('click', function (e) {
      var a = !e.defaultPrevented && e.target.closest && e.target.closest('a[href]')
      if (!a) return
      var to = boardAt(a.href)
      if (to >= 0 && to !== cur) { e.preventDefault(); turn(to) }
      // Nothing outside of the preview opens in here
      else if (/^https?:/i.test(a.href) && a.href.indexOf(prefix) !== 0) e.preventDefault()
    })
  }
  listen(document, null, null)
  settle()
})()
</script></body></html>`
}
