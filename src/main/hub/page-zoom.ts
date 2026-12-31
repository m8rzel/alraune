// Zoom of a page in the content area: the protocol inserts this script at ?ls-zoom=1. The page itself is not changed – the
// UI scales the frame. The script only passes on what the frame swallows (pinch, Cmd/Ctrl + wheel, ⌘+ ⌘− ⌘0) and keeps the
// spot under the pointer in place. Whatever a page handles itself (preventDefault, e.g. maps and 3D views) stays with the page.
import { EDITOR_MARK } from './design-editor'

const SCRIPT = String.raw`(function () {
  if (window.__lsZoom) return
  window.__lsZoom = true
  var parentWin = window.parent
  var z = 1, wide = false, spot = null, gesture = 0, last = 0, timer = 0
  function post(m) { m.__ls = 1; parentWin.postMessage(m, '*') }
  // The spot only counts while zooming, also when nothing changes (already at that level): later the page may scroll and wrap freely
  function keep() { clearTimeout(timer); timer = setTimeout(function () { spot = null }, 400) }
  // Element under the pointer; fixed ones don't scroll along, then the page as a whole counts
  function hold(x, y) {
    var el = document.elementFromPoint(x, y) || document.documentElement
    var box = null
    for (var n = el; n && n !== document.documentElement; n = n.parentElement) {
      var s = getComputedStyle(n)
      if (s.position === 'fixed' || s.position === 'sticky') { el = document.documentElement; box = null; break }
      if (!box && n !== document.body && /auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight) box = n
    }
    var r = el.getBoundingClientRect()
    spot = { el: el, box: box, part: r.height ? (y - r.top) / r.height : 0, x: x, y: y * z }
    gesture++
    keep()
  }
  function settle() {
    if (!spot || !spot.el.isConnected) return
    var r = spot.el.getBoundingClientRect()
    var d = r.top + spot.part * r.height - spot.y / z
    if (Math.abs(d) >= 0.5) (spot.box || window).scrollBy({ top: d, behavior: 'instant' })
  }
  function size() { post({ type: 'zoomSize', width: document.documentElement.scrollWidth, view: innerWidth }) }
  function canScrollX(t, dx) {
    for (var n = t && t.nodeType === 1 ? t : null; n; n = n.parentElement) {
      var root = n === document.documentElement
      if (!root && !/auto|scroll/.test(getComputedStyle(n).overflowX)) continue
      if (dx < 0 ? n.scrollLeft > 0 : n.scrollLeft + n.clientWidth < n.scrollWidth - 1) return true
    }
    return false
  }
  function onWheel(ev) {
    if (ev.defaultPrevented) return
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault()
      if (ev.timeStamp - last > 250 || !spot) hold(ev.clientX, ev.clientY)
      last = ev.timeStamp
      keep()
      return post({ type: 'zoomWheel', delta: ev.deltaY, x: spot.x, gesture: gesture })
    }
    var dx = ev.shiftKey && !ev.deltaX ? ev.deltaY : ev.deltaX
    if (wide && dx && !canScrollX(ev.target, dx)) post({ type: 'zoomPan', dx: dx * z })
  }
  function onKey(ev) {
    if (ev.defaultPrevented || !(ev.metaKey || ev.ctrlKey) || ev.altKey) return
    if (['+', '=', '-', '0'].indexOf(ev.key) < 0) return
    ev.preventDefault()
    post({ type: 'zoomKey', key: ev.key })
  }
  // Attached anew on every event so that it always runs after the page's own handlers
  addEventListener('wheel', function () { removeEventListener('wheel', onWheel); addEventListener('wheel', onWheel, { passive: false }) }, { capture: true, passive: true })
  addEventListener('keydown', function () { removeEventListener('keydown', onKey); addEventListener('keydown', onKey) }, true)
  addEventListener('wheel', onWheel, { passive: false })
  addEventListener('resize', function () { settle(); size() })
  addEventListener('message', function (ev) {
    var m = ev.data
    if (ev.source !== parentWin || !m || m.__ls !== 1) return
    if (m.cmd === 'zoomPing') post({ type: 'zoomReady' })
    else if (m.cmd === 'zoomHold') {
      hold(innerWidth / 2, innerHeight / 2)
      post({ type: 'zoomHeld', x: spot.x, gesture: gesture })
    } else if (m.cmd === 'zoomed' && Number.isFinite(m.z) && m.z > 0) {
      z = m.z
      wide = !!m.wide
      settle()
      if (spot) keep()
    }
  })
  function start() { size(); post({ type: 'zoomReady' }) }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
  addEventListener('load', size)
})()`

/** Inserts the zoom script into an HTML page (before </body>, otherwise at the end). */
export function withPageZoom(html: string): string {
  const tag = `<script ${EDITOR_MARK}>${SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}
