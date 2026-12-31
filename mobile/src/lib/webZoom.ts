// Double tap in a page (artifact, board, picture): zooms in at the finger, or back to the whole page if it is already
// zoomed. Pinching is the web view's own. The page only recognizes the double tap; the web view zooms natively
// (modules/web-zoom), which keeps everything sharp.
// Pages stay usable: double taps on links, buttons, canvases, whatever handles its own touches or changed something
// at the first tap do not zoom.
// The message comes from the page and is checked again in parseZoomMessage.

export interface ZoomRequest {
  /** relative to the current zoom */
  factor: number
  /** Point that stays in place, as a share (0…1) of the visible area */
  x: number
  y: number
}

/**
 * Defines lsDoubleTap(doc, onDouble): calls onDouble(clientX, clientY) in the coordinates of `doc`.
 * Used for the page itself and for the frames of the boards (boardDeck.ts).
 */
export const doubleTapSource = `function lsDoubleTap(doc, onDouble) {
  var win = doc.defaultView
  var OWN = 'a[href],button,input,select,textarea,label,summary,video,audio,canvas,iframe,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=tab],[role=switch],[role=checkbox],[role=slider],[onclick]'
  // The browser would otherwise zoom by itself on wide pages; pages can still set their own touch-action
  var st = doc.createElement('style')
  st.textContent = ':where(html){touch-action:manipulation}'
  ;(doc.head || doc.documentElement).appendChild(st)
  var own = function (el) {
    if (!el || !el.closest) return false
    if (el.closest(OWN)) return true
    if (win.getComputedStyle(el).cursor === 'pointer') return true
    for (var e = el; e; e = e.parentElement) if (win.getComputedStyle(e).touchAction === 'none') return true
    return false
  }
  var start = null, last = null, usedAt = 0
  // A tap that changes the page belongs to the page, even if nothing shows it can be tapped
  var watch = new win.MutationObserver(function () { usedAt = Date.now() })
  win.addEventListener('click', function () {
    watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
    win.setTimeout(function () { watch.disconnect() }, 0)
  }, true)
  doc.addEventListener('touchstart', function (e) {
    var t = e.touches[0]
    start = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, sx: t.screenX, sy: t.screenY, at: Date.now() } : null
    if (!start) last = null
  }, { passive: true })
  doc.addEventListener('touchend', function (e) {
    var t = e.changedTouches[0]
    var tap = start && !e.touches.length && !e.defaultPrevented && Date.now() - start.at < 260 && Math.hypot(t.screenX - start.sx, t.screenY - start.sy) < 12
    if (!tap || own(e.target)) { last = null; return }
    var before = last
    last = start
    if (!before || start.at - before.at > 380 || Math.hypot(start.sx - before.sx, start.sy - before.sy) > 36 || usedAt >= before.at) return
    last = null
    // No click and no selected word from the second tap
    if (e.cancelable) e.preventDefault()
    onDouble(start.x, start.y)
  }, { passive: false })
}`

/**
 * Defines lsZoomAt(x, y): asks the app to zoom at this point of the layout viewport. The scale before the first touch
 * counts as "not zoomed": wide pages start scaled down.
 */
export const zoomAtSource = `var lsBase = 0
window.addEventListener('touchstart', function () {
  if (!lsBase && window.visualViewport) lsBase = visualViewport.scale
}, { capture: true, passive: true })
function lsZoomed() {
  return !!window.visualViewport && visualViewport.scale > (lsBase || visualViewport.scale) * 1.05
}
function lsZoomAt(x, y) {
  var v = window.visualViewport
  if (!v || !window.ReactNativeWebView) return
  window.ReactNativeWebView.postMessage(JSON.stringify({
    __lsZoom: 1,
    factor: lsZoomed() ? lsBase / v.scale : 2.5,
    x: (x - v.offsetLeft) / v.width,
    y: (y - v.offsetTop) / v.height
  }))
}`

/**
 * While the page is loading: allows pinching where the page forbids it. Android fixes the limits of the zoom with the
 * first layout, so this has to run before the page itself (modules/web-zoom does that there). It also merges the new
 * values into the old ones: what is only left out stays forbidden.
 */
export const unlockScript = `;(function () {
  if (window.top !== window) return
  var unlock = function () {
    var meta = document.querySelector('meta[name=viewport]')
    if (!meta) return
    var parts = meta.content.split(/[,;]/).map(function (p) { return p.trim() }).filter(Boolean)
    var free = parts.filter(function (p) {
      var kv = p.toLowerCase().split('=')
      var key = kv[0].trim(), value = (kv[1] || '').trim()
      if (key === 'user-scalable') return value === 'yes' || value === '1'
      return key !== 'maximum-scale' || parseFloat(value) >= 5
    })
    if (free.length !== parts.length) meta.content = free.concat('maximum-scale=5', 'user-scalable=yes').join(', ')
  }
  unlock()
  if (document.readyState !== 'loading') return
  var watch = new MutationObserver(unlock)
  watch.observe(document, { childList: true, subtree: true })
  document.addEventListener('DOMContentLoaded', function () { watch.disconnect(); unlock() })
})();`

/** For every page in the artifact view, after loading: the double tap (and the viewport, if the page set it late). */
export const zoomScript = `(function () {
  if (window.__lsZoomReady) return
  window.__lsZoomReady = true
  ${unlockScript}
  ${zoomAtSource}
  ${doubleTapSource}
  lsDoubleTap(document, lsZoomAt)
})(); true;`

/** Checked zoom request from a WebView message, or null if it is not one. */
export function parseZoomMessage(m: unknown): ZoomRequest | null {
  if (!m || typeof m !== 'object') return null
  const o = m as { __lsZoom?: unknown; factor?: unknown; x?: unknown; y?: unknown }
  if (o.__lsZoom !== 1) return null
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (!num(o.factor) || !num(o.x) || !num(o.y) || o.factor < 0.01 || o.factor > 20) return null
  const share = (v: number) => Math.min(1, Math.max(0, v))
  return { factor: o.factor, x: share(o.x), y: share(o.y) }
}
