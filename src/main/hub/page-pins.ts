// Kommentar-Pins auf einfachen HTML-Artefakten (keine Designs): das Protokoll setzt dieses Skript bei ?ls-pins=1 ein.
// Die Seite bleibt bedienbar; nur im Kommentar-Modus fängt ein Klick die Stelle ab. Es spricht wie der Board-Editor nur
// per postMessage mit der Oberfläche (die jede Nachricht prüft) und ändert nichts an der Seite selbst.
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

/** Setzt das Pin-Skript in eine HTML-Seite (vor </body>, sonst ans Ende). */
export function withPagePins(html: string): string {
  const tag = `<script ${EDITOR_MARK}>${SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}
