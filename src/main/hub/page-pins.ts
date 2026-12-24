// Comment pins on simple HTML artifacts (not designs): the protocol inserts this script at ?ls-pins=1.
// The page stays usable; only in comment mode does a click capture the spot. Like the board editor it only talks
// to the UI via postMessage (which checks every message) and changes nothing on the page itself.
import { EDITOR_MARK, PIN_JS } from './design-editor'

const SCRIPT = String.raw`(function () {
  if (window.__lsPins) return
  window.__lsPins = true
  var MARK = 'data-ls-editor'
  var parentWin = window.parent
  var on = false
${PIN_JS}
  function post(m) { m.__ls = 1; parentWin.postMessage(m, '*') }
  var css = document.createElement('style')
  css.setAttribute(MARK, '')
  css.textContent = 'html[' + MARK + '-tool=comment] body *,html[' + MARK + '-tool=comment] body{cursor:crosshair!important}' + PIN_CSS
  ;(document.head || document.documentElement).appendChild(css)
  document.addEventListener('click', function (ev) {
    var pin = ev.target && ev.target.closest ? ev.target.closest('[' + MARK + '-pin]') : null
    if (pin) {
      ev.preventDefault(); ev.stopPropagation()
      post({ type: 'pinClick', id: pin.getAttribute(MARK + '-pin'), cx: ev.clientX, cy: ev.clientY })
      return
    }
    if (!on) return
    ev.preventDefault(); ev.stopPropagation()
    var e = ev.target && ev.target.nodeType === 1 && ev.target !== document.body && ev.target !== document.documentElement ? ev.target : null
    post({ type: 'pin', anchor: null, target: e ? targetName(e) : null, x: ev.pageX, y: ev.pageY, cx: ev.clientX, cy: ev.clientY })
  }, true)
  ;['mousedown', 'submit', 'auxclick'].forEach(function (k) {
    document.addEventListener(k, function (ev) { if (on) { ev.preventDefault(); ev.stopPropagation() } }, true)
  })
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') post({ type: 'key', key: 'Escape' }) }, true)
  window.addEventListener('message', function (ev) {
    var m = ev.data
    if (ev.source !== parentWin || !m || m.__ls !== 1 || typeof m.cmd !== 'string') return
    if (m.cmd === 'mode') { on = !!m.on; document.documentElement.setAttribute(MARK + '-tool', on ? 'comment' : 'select') }
    else if (m.cmd === 'pins') drawPins(m.pins)
  })
  function start() { post({ type: 'ready' }) }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()`

// Page view and in-place editing show the same spot: reports the scroll position and jumps to it on request
const SCROLL_SCRIPT = `(function () {
  var parentWin = window.parent
  addEventListener('scroll', function () { parentWin.postMessage({ __ls: 1, type: 'scroll', y: Math.round(scrollY) }, '*') }, { passive: true })
  addEventListener('message', function (ev) {
    var m = ev.data
    if (ev.source === parentWin && m && m.__ls === 1 && m.cmd === 'scrollTo' && Number.isFinite(m.y)) scrollTo({ top: m.y, behavior: 'instant' })
  })
  parentWin.postMessage({ __ls: 1, type: 'scrollReady' }, '*')
})()`

/** Inserts the scroll script into an HTML page (page view of an artifact). */
export function withPageScroll(html: string): string {
  const tag = `<script ${EDITOR_MARK}>${SCROLL_SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}

/** Inserts the pin script into an HTML page (before </body>, otherwise at the end). */
export function withPagePins(html: string): string {
  const tag = `<script ${EDITOR_MARK}>${SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}
