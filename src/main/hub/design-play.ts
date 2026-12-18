// Abspielen eines Designs (Prototyp): das Protokoll setzt dieses Skript bei ?ls-play=1 in Board-Seiten ein.
// Klicks auf Links zu anderen Boards (boards/<id>.html, <id>.html oder #board-<id>) gehen nicht in den Rahmen,
// sondern per postMessage an die Oberfläche, die dann das Board wechselt. Sonst ändert es nichts an der Seite.
import { EDITOR_MARK } from './design-editor'

const SCRIPT = String.raw`(function () {
  if (window.__lsPlay) return
  window.__lsPlay = true
  var ID = /^[a-z0-9][a-z0-9-]{0,63}$/
  function target(a) {
    var href = a.getAttribute('href') || ''
    var m = /^#board-([a-z0-9-]+)$/.exec(href)
    if (m && ID.test(m[1])) return m[1]
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && href.indexOf(location.protocol) !== 0) return null
    var u
    try { u = new URL(href, location.href) } catch (e) { return null }
    if (u.origin !== location.origin) return null
    m = /\/boards\/([a-z0-9-]+)\.html$/.exec(u.pathname) || /^\/([a-z0-9-]+)\.html$/.exec(u.pathname)
    return m && ID.test(m[1]) ? m[1] : null
  }
  document.addEventListener('click', function (ev) {
    if (ev.defaultPrevented || ev.button !== 0) return
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null
    if (!a) return
    var id = target(a)
    if (!id) return
    ev.preventDefault()
    window.parent.postMessage({ __ls: 1, type: 'play-go', board: id }, '*')
  }, true)
  // Esc gehört immer dem Abspieler (beendet ihn); Pfeiltasten nur, solange kein Eingabefeld den Fokus hat
  document.addEventListener('keydown', function (ev) {
    var t = ev.target
    if (ev.key !== 'Escape' && t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
    if (['Escape', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].indexOf(ev.key) < 0) return
    window.parent.postMessage({ __ls: 1, type: 'play-key', key: ev.key }, '*')
  }, true) // Erfassungsphase: auch wenn die Seite die Taste selbst abfängt
})()`

export function withPlayLinks(html: string): string {
  const tag = `<script ${EDITOR_MARK}>${SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}

/** Board-Datei eines Designs, auch einer älteren Version (/@v<n>/boards/<id>.html). */
export function isBoardPath(pathname: string): boolean {
  return /^(\/@v\d+)?\/boards\/[a-z0-9][a-z0-9-]*\.html$/.test(pathname)
}
