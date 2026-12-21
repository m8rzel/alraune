// Fertig gerenderten Stand einer Artefakt-Seite als HTML erfassen (für Lese-Links von Live- und Skriptseiten).
// Läuft IN der Seite: als Antwort auf eine Anfrage der Vorschau (Live-Seiten, page-script.ts) oder im unsichtbaren
// Fenster (Skriptseiten ohne Live-Laufzeit, links-render.ts). Übernimmt, was der DOM allein nicht zeigt: Werte von
// Eingabefeldern, Canvas als Bild, per CSSOM gesetzte Stile (insertRule, adoptedStyleSheets) und lesbare Stylesheets.
// Skripte entfernt der Hauptprozess danach ohnehin (link-artifact.ts stripScripts); die Web-Ansicht zeigt nur ohne Skripte.

/** Ausdruck (JavaScript-Quelltext), der das HTML der Seite als Text liefert */
export const SERIALIZE_PAGE = String.raw`(function () {
  var doc = document
  var clone = doc.documentElement.cloneNode(true)
  var pick = 'input,textarea,select,canvas'
  var from = doc.documentElement.querySelectorAll(pick), to = clone.querySelectorAll(pick)
  for (var i = 0; i < from.length && i < to.length; i++) {
    var s = from[i], d = to[i], tag = s.tagName
    try {
      if (tag === 'INPUT') {
        if (s.type === 'checkbox' || s.type === 'radio') { if (s.checked) d.setAttribute('checked', ''); else d.removeAttribute('checked') }
        else if (s.type !== 'password' && s.type !== 'file') d.setAttribute('value', s.value)
      } else if (tag === 'TEXTAREA') d.textContent = s.value
      else if (tag === 'SELECT') {
        for (var j = 0; j < s.options.length && j < d.options.length; j++) { if (s.options[j].selected) d.options[j].setAttribute('selected', ''); else d.options[j].removeAttribute('selected') }
      } else if (tag === 'CANVAS') {
        var img = doc.createElement('img')
        img.src = s.toDataURL('image/png')
        img.width = s.width; img.height = s.height
        if (s.getAttribute('class')) img.setAttribute('class', s.getAttribute('class'))
        if (s.getAttribute('style')) img.setAttribute('style', s.getAttribute('style'))
        var r = s.getBoundingClientRect()
        if (r.width && r.height) img.style.width = r.width + 'px', img.style.height = r.height + 'px'
        d.parentNode && d.parentNode.replaceChild(img, d)
      }
    } catch (e) {}
  }
  function rulesOf(sheet) { try { var out = []; for (var k = 0; k < sheet.cssRules.length; k++) out.push(sheet.cssRules[k].cssText); return out.join('\n') } catch (e) { return null } }
  var nodes = doc.documentElement.querySelectorAll('style,link'), copies = clone.querySelectorAll('style,link')
  for (var n = 0; n < nodes.length && n < copies.length; n++) {
    var node = nodes[n], copy = copies[n]
    if (!node.sheet) continue
    var text = rulesOf(node.sheet)
    if (text === null) continue
    var st = doc.createElement('style')
    st.textContent = text
    if (node.getAttribute('media')) st.setAttribute('media', node.getAttribute('media'))
    copy.parentNode && copy.parentNode.replaceChild(st, copy)
  }
  var adopted = doc.adoptedStyleSheets || []
  for (var a = 0; a < adopted.length; a++) {
    var t = rulesOf(adopted[a])
    if (!t) continue
    var as = doc.createElement('style')
    as.textContent = t
    ;(clone.querySelector('head') || clone).appendChild(as)
  }
  var drop = clone.querySelectorAll('script,noscript,[data-ls-runtime],[data-ls-editor]')
  for (var x = 0; x < drop.length; x++) drop[x].parentNode && drop[x].parentNode.removeChild(drop[x])
  return '<!doctype html>\n' + clone.outerHTML
})()`

/**
 * Antwort-Teil für das Laufzeit-Skript: Die Vorschau (nur das Elternfenster) fragt {__ls:1, type:'snapshot-request',
 * nonce}; die Seite antwortet {__ls:1, type:'snapshot', nonce, html}. Die Oberfläche prüft Absender und nonce.
 */
export const SNAPSHOT_RESPONDER = String.raw`if (typeof window.addEventListener === 'function') window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return
    var d = e.data
    if (!d || typeof d !== 'object' || d.__ls !== 1 || d.type !== 'snapshot-request' || typeof d.nonce !== 'string') return
    var html = ''
    try { html = ${SERIALIZE_PAGE} } catch (err) { html = '' }
    try { window.parent.postMessage({ __ls: 1, type: 'snapshot', nonce: d.nonce, html: html }, '*') } catch (err) {}
  })`
