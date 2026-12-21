// Board-Editor: Skript, das das Protokoll bei ?ls-edit=1 in ein Board einsetzt. Es läuft im abgeschotteten iframe
// (sandbox ohne same-origin) und spricht nur per postMessage mit dem Fenster darüber: Auswahl, Ebenen, Stil- und
// Textänderungen, Einfügen, Rückgängig. Jeder Befehl wirkt zweimal: auf das sichtbare DOM und auf eine Kopie des
// Quelltexts (DOMParser, dort laufen keine Skripte). Gespeichert wird nur die Kopie – was Skripte des Boards zur
// Laufzeit erzeugen, landet nie im HTML. data-ls-id bleibt im HTML (stabile Kennung für Auswahl und Kommentare).
// Gespeichert wird im Renderer über hub.design.change – das Skript selbst schreibt nichts.
// Vertrauensgrenze: Skripte des Boards laufen im selben Fenster und können Nachrichten fälschen. Mehr als das eigene,
// gerade geöffnete Board ändern können sie damit nicht (der Renderer speichert nur dieses Board, prüft jede Nachricht
// und drosselt Speicherungen) – genau so viel, wie ihnen als Inhalt des Boards ohnehin zusteht.
import { t } from '@shared/i18n'

/** Markiert alles, was nur der Editor einsetzt; beim Speichern wird es entfernt. */
export const EDITOR_MARK = 'data-ls-editor'

/** Pins und Element-Namen: gemeinsam für den Board-Editor und das Pin-Skript einfacher Seiten (braucht MARK) */
export const PIN_JS = String.raw`
  var PIN_CSS = '[' + MARK + '-pin]{position:absolute;z-index:2147483645;transform:translate(-50%,-100%);min-width:24px;height:24px;padding:0 6px;box-sizing:border-box;border-radius:12px 12px 12px 0;' +
    'display:flex;align-items:center;justify-content:center;font:600 11.5px/1 -apple-system,system-ui,sans-serif;color:#fff;background:#3e63ff;box-shadow:0 1px 4px rgba(0,0,0,.25);cursor:pointer!important}' +
    '[' + MARK + '-pin][data-done]{background:#e8e8eb;color:#5f5f67}' +
    '[' + MARK + '-pin][data-draft]{background:#fff;color:#3e63ff;border:1px dashed #3e63ff}' +
    '[' + MARK + '-pin][data-active]{outline:2px solid #3e63ff;outline-offset:1px}'
  function targetName(e) {
    var t = e.tagName.toLowerCase()
    var txt = (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    return txt ? t + ' „' + txt + '“' : t + (e.classList.length ? '.' + e.classList[0] : '')
  }
  // Kommentar-Pins: nur Anzeige (Editor-Markierung, landen nie im HTML)
  var pinLayer = null
  function drawPins(list) {
    if (pinLayer) pinLayer.remove()
    pinLayer = document.createElement('div')
    pinLayer.setAttribute(MARK, '')
    pinLayer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483645'
    ;(Array.isArray(list) ? list : []).slice(0, 500).forEach(function (p) {
      var d = document.createElement('div')
      d.setAttribute(MARK, '')
      d.setAttribute(MARK + '-pin', String(p.id))
      if (p.done) d.setAttribute('data-done', '')
      if (p.draft) d.setAttribute('data-draft', '')
      if (p.active) d.setAttribute('data-active', '')
      d.style.left = Number(p.x) + 'px'
      d.style.top = Number(p.y) + 'px'
      d.textContent = p.done ? '✓' : String(p.n)
      pinLayer.appendChild(d)
    })
    document.documentElement.appendChild(pinLayer)
  }
`

const SCRIPT = String.raw`(function () {
  if (window.__lsEditor) return
  window.__lsEditor = true
  var MARK = 'data-ls-editor'
  var L = __LS_LABELS__
${PIN_JS}
  var SKIP = 'script,style,link,meta,title,head,noscript,template,br,[' + MARK + ']'
  var parentWin = window.parent
  function post(m) { m.__ls = 1; parentWin.postMessage(m, '*') }
  var tool = 'select'
  var selected = null
  var extra = [] // weitere gewählte Elemente (Umschalt-Klick); selected bleibt das erste
  var editing = null
  var undo = []
  var redo = []
  var seq = 0
  var root = document.documentElement

  // ---------- Quelltext und Kennungen ----------
  var srcEl = document.querySelector('script[' + MARK + '-src]')
  var srcDoc = new DOMParser().parseFromString(srcEl ? JSON.parse(srcEl.textContent) : '<!DOCTYPE html><html><body></body></html>', 'text/html')
  var hadDoctype = srcEl ? /^\s*(<!--[\s\S]*?-->\s*)*<!doctype/i.test(JSON.parse(srcEl.textContent)) : true
  function q(doc, id) { return id ? doc.querySelector('[data-ls-id="' + String(id).replace(/["\\]/g, '') + '"]') : null }
  function taken(id) { return !!(q(document, id) || q(srcDoc, id)) }
  function freshId() { var id; do { id = 'e' + (++seq).toString(36) } while (taken(id)); return id }
  function kids(e) {
    var out = []
    for (var i = 0; i < e.children.length; i++) if (!e.children[i].matches(SKIP)) out.push(e.children[i])
    return out
  }
  // Erst hier vergebene Kennungen (noch nicht gespeichert): nach einem Neuladen können sie anders ausfallen
  var autoIds = {}
  // Quelle: fehlende oder doppelte Kennungen vergeben
  function idSource(e, used) {
    var ks = kids(e)
    for (var i = 0; i < ks.length; i++) {
      var id = ks[i].getAttribute('data-ls-id')
      if (!id || id === 'body' || used[id]) { id = freshId(); ks[i].setAttribute('data-ls-id', id); autoIds[id] = 1 }
      used[id] = 1
      idSource(ks[i], used)
    }
  }
  // Sichtbares DOM der Quelle zuordnen: gleiche Tags in gleicher Reihenfolge; alles andere hat ein Skript erzeugt
  var generated = new WeakSet()
  function match(live, src) {
    var ls = kids(live)
    var ss = src ? kids(src) : []
    var j = 0
    for (var i = 0; i < ls.length; i++) {
      var hit = null
      for (var k = j; k < ss.length; k++) if (ss[k].tagName === ls[i].tagName) { hit = ss[k]; j = k + 1; break }
      if (hit) {
        ls[i].setAttribute('data-ls-id', hit.getAttribute('data-ls-id'))
        match(ls[i], hit)
      } else {
        markGenerated(ls[i])
      }
    }
  }
  function markGenerated(e) {
    if (!e.getAttribute('data-ls-id')) e.setAttribute('data-ls-id', freshId())
    generated.add(e)
    kids(e).forEach(markGenerated)
  }
  function ensureIds() {
    document.body.setAttribute('data-ls-id', 'body')
    srcDoc.body.setAttribute('data-ls-id', 'body')
    idSource(srcDoc.body, {})
    match(document.body, srcDoc.body)
  }
  function byId(id) { return q(document, id) }
  function srcOf(e) { return e && !generated.has(e) ? q(srcDoc, e.getAttribute('data-ls-id')) : null }
  function selectable(t) {
    while (t && t.nodeType === 1) {
      if (t.closest('[' + MARK + ']')) return null
      if (t.getAttribute('data-ls-id') && !t.matches(SKIP)) return t
      t = t.parentElement
    }
    return null
  }
  function isLeaf(e) { return e.children.length === 0 && e.tagName !== 'IMG' && e.tagName !== 'INPUT' && e.tagName !== 'SVG' }

  // ---------- Rahmen ----------
  var css = document.createElement('style')
  css.setAttribute(MARK, '')
  css.textContent = '[' + MARK + '-box]{position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;display:none}' +
    '[' + MARK + '-box=hover]{outline:1px solid #3e63ff}' +
    '[' + MARK + '-box=sel],[' + MARK + '-box=more]{outline:2px solid #3e63ff}' +
    '[' + MARK + '-box=sel] span{position:absolute;left:-2px;top:-20px;font:500 11px/18px -apple-system,system-ui,sans-serif;color:#fff;background:#3e63ff;padding:0 5px;border-radius:3px 3px 0 0;white-space:nowrap}' +
    'html[' + MARK + '-tool=select] body *,html[' + MARK + '-tool=select] body{cursor:default!important}' +
    'html[' + MARK + '-tool=text] body *,html[' + MARK + '-tool=text] body{cursor:text!important}' +
    'html[' + MARK + '-tool=box] body *,html[' + MARK + '-tool=box] body{cursor:crosshair!important}' +
    'html[' + MARK + '-tool=comment] body *,html[' + MARK + '-tool=comment] body{cursor:crosshair!important}' +
    PIN_CSS +
    '[contenteditable=true]{outline:2px solid #3e63ff!important;cursor:text!important}'
  ;(document.head || root).appendChild(css)
  function box(kind) {
    var d = document.createElement('div')
    d.setAttribute(MARK + '-box', kind)
    d.setAttribute(MARK, '')
    if (kind === 'sel') d.appendChild(document.createElement('span'))
    root.appendChild(d)
    return d
  }
  var hoverBox = box('hover')
  var selBox = box('sel')
  function place(b, e) {
    if (!e || !e.isConnected) { b.style.display = 'none'; return }
    var r = e.getBoundingClientRect()
    b.style.display = 'block'
    b.style.left = r.left + 'px'; b.style.top = r.top + 'px'; b.style.width = r.width + 'px'; b.style.height = r.height + 'px'
  }
  function name(e) {
    var t = e.tagName.toLowerCase()
    if (e === document.body) return L.page
    var txt = isLeaf(e) ? (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40) : ''
    return txt ? t + ' · ' + txt : t + (e.classList.length ? '.' + e.classList[0] : '')
  }
  var moreBoxes = []
  function refresh() {
    place(selBox, selected)
    if (selected && selBox.firstChild) selBox.firstChild.textContent = extra.length ? extra.length + 1 + ' Elemente' : name(selected)
    while (moreBoxes.length < extra.length) moreBoxes.push(box('more'))
    for (var i = 0; i < moreBoxes.length; i++) place(moreBoxes[i], extra[i] || null)
  }
  function multi() {
    extra = extra.filter(function (x) { return x.isConnected && x !== selected })
    refresh()
    post({ type: 'multi', ids: selected && extra.length ? [selected].concat(extra).map(function (x) { return x.getAttribute('data-ls-id') }) : [] })
  }
  /** Umschalt-Klick: Element zur Auswahl dazu oder wieder heraus */
  function toggle(e) {
    if (!e || e === document.body || !srcOf(e)) return
    if (!selected || selected === document.body) { select(e); return }
    if (e === selected) { selected = extra.shift() || null; post({ type: 'select', info: info(selected) }) }
    else if (extra.indexOf(e) >= 0) extra.splice(extra.indexOf(e), 1)
    else extra.push(e)
    multi()
  }
  function chosen() { return selected ? [selected].concat(extra) : [] }
  window.addEventListener('scroll', refresh, true)
  window.addEventListener('resize', refresh)

  // ---------- Berichte an den Renderer ----------
  function tree() {
    var out = []
    function walk(e, depth) {
      if (out.length >= 1500) return
      for (var i = 0; i < e.children.length; i++) {
        var c = e.children[i]
        if (c.matches(SKIP) || !c.getAttribute('data-ls-id')) continue
        var leaf = isLeaf(c)
        out.push({ id: c.getAttribute('data-ls-id'), tag: c.tagName.toLowerCase(), text: leaf ? (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '', cls: c.classList.length ? c.classList[0] : '', depth: depth, leaf: leaf, generated: generated.has(c), auto: generated.has(c) || !!autoIds[c.getAttribute('data-ls-id')] })
        walk(c, depth + 1)
      }
    }
    if (document.body) walk(document.body, 0)
    post({ type: 'tree', nodes: out })
  }
  function info(e) {
    if (!e) return null
    var cs = getComputedStyle(e)
    return {
      id: e.getAttribute('data-ls-id'), tag: e.tagName.toLowerCase(), label: name(e), isBody: e === document.body, generated: !srcOf(e),
      text: isLeaf(e) && e !== document.body ? e.textContent : null,
      src: e.tagName === 'IMG' ? e.getAttribute('src') : null,
      href: e.tagName === 'A' ? e.getAttribute('href') || '' : null,
      styles: {
        color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize, fontWeight: cs.fontWeight, textAlign: cs.textAlign,
        width: cs.width, height: cs.height, padding: cs.padding, margin: cs.margin, borderRadius: cs.borderRadius, opacity: cs.opacity,
        display: cs.display, gap: cs.gap, flexDirection: cs.flexDirection, justifyContent: cs.justifyContent, alignItems: cs.alignItems,
        borderWidth: cs.borderTopWidth, borderColor: cs.borderTopColor, borderStyle: cs.borderTopStyle, fontFamily: cs.fontFamily
      },
      inline: e.getAttribute('style') || ''
    }
  }
  function history() { post({ type: 'history', canUndo: undo.length > 0, canRedo: redo.length > 0 }) }

  // ---------- Bearbeiten ----------
  function snapshot() {
    return {
      html: document.body.innerHTML, style: document.body.getAttribute('style'), src: srcDoc.body.innerHTML, srcStyle: srcDoc.body.getAttribute('style'),
      root: root.getAttribute('style'), srcRoot: srcDoc.documentElement.getAttribute('style')
    }
  }
  function setStyleAttr(e, v) { if (v === null) e.removeAttribute('style'); else e.setAttribute('style', v) }
  function checkpoint() {
    undo.push(snapshot())
    if (undo.length > 80) undo.shift()
    redo = []
  }
  function restore(s) {
    var keep = selected && selected.getAttribute('data-ls-id')
    extra = []
    multi()
    document.body.innerHTML = s.html
    setStyleAttr(document.body, s.style)
    srcDoc.body.innerHTML = s.src
    setStyleAttr(srcDoc.body, s.srcStyle)
    setStyleAttr(root, s.root)
    setStyleAttr(srcDoc.documentElement, s.srcRoot)
    generated = new WeakSet()
    match(document.body, srcDoc.body)
    select(byId(keep), true)
  }
  /** Gespeicherter Quelltext (ohne Editor-Zusätze) */
  function source() { return (hadDoctype ? '<!DOCTYPE html>\n' : '') + srcDoc.documentElement.outerHTML + '\n' }
  function changed() {
    autoIds = {} // der Quelltext mit allen Kennungen geht jetzt zum Speichern
    refresh()
    tree()
    history()
    // aktueller Quelltext gleich mit: geht der Editor ohne Speichern zu (Ansicht gewechselt, Fenster zu), sichert die Oberfläche ihn
    post({ type: 'changed', html: source() })
    if (selected) post({ type: 'select', info: info(selected) })
  }
  function select(e, quiet) {
    selected = e && e.isConnected ? e : null
    if (extra.length) { extra = []; multi() }
    refresh()
    post({ type: 'select', info: info(selected) })
  }
  function stopEditing() {
    if (!editing) return
    var e = editing
    editing = null
    post({ type: 'editing', on: false })
    e.removeAttribute('contenteditable')
    var s = srcOf(e)
    if (s && e.innerHTML !== e.__lsBefore) {
      s.innerHTML = e.innerHTML
      changed()
    } else undo.pop()
  }
  // Formen zum Einfügen: Tag, Stil, Text
  var SHAPES = {
    text: ['p', 'margin:0', L.newText],
    box: ['div', 'width:160px;height:96px;background:#e8e8eb;border-radius:8px'],
    ellipse: ['div', 'width:96px;height:96px;background:#e8e8eb;border-radius:50%'],
    line: ['hr', 'width:100%;height:0;border:0;border-top:1px solid #cfcfd4;margin:8px 0'],
    button: ['button', 'padding:10px 18px;border:0;border-radius:8px;background:#111113;color:#fff;font:inherit;font-weight:600', 'Knopf'],
    image: ['div', 'width:240px;height:150px;background:#f0f0f2 linear-gradient(135deg,transparent 49.5%,#cfcfd4 49.5%,#cfcfd4 50.5%,transparent 50.5%);border:1px solid #cfcfd4;border-radius:8px'],
    frame: ['div', 'display:flex;flex-direction:column;gap:12px;padding:16px;min-height:80px;border:1px solid #cfcfd4;border-radius:10px'],
    note: ['div', 'padding:12px 14px;background:#fdf0b0;color:#4a3f10;border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,.15);font-size:13px;max-width:220px', 'Notiz']
  }
  function insert(kind, into) {
    var c = into || selected || document.body
    if (isLeaf(c) && c !== document.body) c = c.parentElement || document.body
    while (c !== document.body && !srcOf(c)) c = c.parentElement || document.body
    var sc = c === document.body ? srcDoc.body : srcOf(c)
    checkpoint()
    var id = freshId()
    var n
    function make(doc) {
      var x
      var shape = SHAPES[kind] || SHAPES.box
      x = doc.createElement(shape[0])
      if (shape[2]) x.textContent = shape[2]
      x.setAttribute('style', shape[1])
      x.setAttribute('data-ls-id', id)
      return x
    }
    n = make(document)
    c.appendChild(n)
    sc.appendChild(make(srcDoc))
    changed()
    select(n)
    if (n.scrollIntoView) n.scrollIntoView({ block: 'nearest' }) // Eingefügtes sichtbar machen (z. B. unten an der Seite)
    setTool('select')
    post({ type: 'tool', tool: 'select' })
  }
  function setTool(t) {
    tool = t === 'text' || t === 'box' || t === 'comment' ? t : 'select'
    root.setAttribute(MARK + '-tool', tool)
  }

  // ---------- Maus und Tastatur im Board ----------
  document.addEventListener('mousemove', function (ev) {
    if (editing) return
    place(hoverBox, selectable(ev.target))
  }, true)
  document.addEventListener('mouseleave', function () { place(hoverBox, null) }, true)
  function swallow(ev) {
    if (editing && editing.contains(ev.target)) return false
    ev.preventDefault()
    ev.stopPropagation()
    return true
  }
  document.addEventListener('mousedown', function (ev) {
    if (editing && !editing.contains(ev.target)) stopEditing()
    swallow(ev)
  }, true)
  document.addEventListener('click', function (ev) {
    if (!swallow(ev)) return
    var pinEl = ev.target && ev.target.closest ? ev.target.closest('[' + MARK + '-pin]') : null
    if (pinEl) { post({ type: 'pinClick', id: pinEl.getAttribute(MARK + '-pin'), cx: ev.clientX, cy: ev.clientY }); return }
    var e = selectable(ev.target)
    if (tool === 'comment') {
      // Stelle im Dokument; das Element ist nur ein Hinweis für die Harness
      var src = e && e !== document.body ? srcOf(e) : null
      post({ type: 'pin', anchor: src ? e.getAttribute('data-ls-id') : null, target: e && e !== document.body ? targetName(e) : null, x: ev.pageX, y: ev.pageY, cx: ev.clientX, cy: ev.clientY })
      return
    }
    if (tool === 'text' || tool === 'box') return insert(tool, e)
    if (ev.shiftKey) return toggle(e)
    select(e)
  }, true)
  document.addEventListener('dblclick', function (ev) {
    if (!swallow(ev)) return
    var e = selectable(ev.target)
    if (!e || e === document.body || !isLeaf(e) || !srcOf(e)) return
    checkpoint()
    e.__lsBefore = e.innerHTML
    editing = e
    post({ type: 'editing', on: true })
    select(e)
    e.setAttribute('contenteditable', 'true')
    e.focus()
    var r = document.createRange()
    r.selectNodeContents(e)
    var s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
  }, true)
  ;['submit', 'auxclick', 'contextmenu', 'dragstart'].forEach(function (k) { document.addEventListener(k, swallow, true) })
  document.addEventListener('keydown', function (ev) {
    if (editing) {
      if (ev.key === 'Escape' || (ev.key === 'Enter' && !ev.shiftKey)) { ev.preventDefault(); stopEditing(); }
      return
    }
    var mod = ev.metaKey || ev.ctrlKey
    if (mod && ev.key.toLowerCase() === 'z') { ev.preventDefault(); ev.shiftKey ? cmd({ cmd: 'redo' }) : cmd({ cmd: 'undo' }); return }
    if (mod && ev.key.toLowerCase() === 'd' && selected) { ev.preventDefault(); cmd({ cmd: 'duplicate', id: selected.getAttribute('data-ls-id') }); return }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && extra.length) { ev.preventDefault(); cmd({ cmd: 'deleteMany', ids: chosen().map(function (x) { return x.getAttribute('data-ls-id') }) }); return }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && selected && selected !== document.body) { ev.preventDefault(); cmd({ cmd: 'delete', id: selected.getAttribute('data-ls-id') }); return }
    if (ev.key === 'Escape' && extra.length) { ev.preventDefault(); extra = []; multi(); return }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      if (!selected) post({ type: 'key', key: 'Escape' }) // nichts gewählt: zurück zur Leinwand
      else select(selected !== document.body ? selectable(selected.parentElement) : null)
      return
    }
    if (!mod && !ev.altKey) post({ type: 'key', key: ev.key })
  }, true)

  // ---------- Anpassungen (CSS-Variablen) und Code ----------
  function vars() {
    var out = {}
    function scan(rules) {
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i]
        if (r.cssRules && !r.selectorText) { scan(r.cssRules); continue }
        if (!r.style || !/^\s*(:root|html|body)\s*$/.test(r.selectorText || '')) continue
        for (var j = 0; j < r.style.length; j++) {
          var n = r.style[j]
          if (n.indexOf('--') === 0) out[n] = r.style.getPropertyValue(n).trim()
        }
      }
    }
    for (var k = 0; k < document.styleSheets.length; k++) {
      var sh = document.styleSheets[k]
      if (sh.ownerNode && sh.ownerNode.hasAttribute && sh.ownerNode.hasAttribute(MARK)) continue
      try { scan(sh.cssRules) } catch (e) {}
    }
    var list = []
    for (var name in out) list.push({ name: name, value: getComputedStyle(root).getPropertyValue(name).trim() || out[name] })
    post({ type: 'vars', vars: list.slice(0, 200) })
  }
  function code(e) {
    var s = e === document.body ? srcDoc.body : srcOf(e)
    post({ type: 'code', id: e.getAttribute('data-ls-id'), html: s ? (e === document.body ? s.innerHTML : s.outerHTML) : null })
  }
  function rematch() {
    generated = new WeakSet()
    idSource(srcDoc.body, {})
    match(document.body, srcDoc.body)
  }

  // Ausrichten im Elternelement (Fluss-Layout): Ränder für Blöcke, align-self für Flex-Kinder
  var ALIGN = {
    left: { marginLeft: '0', marginRight: 'auto', alignSelf: 'flex-start' },
    center: { marginLeft: 'auto', marginRight: 'auto', alignSelf: 'center' },
    right: { marginLeft: 'auto', marginRight: '0', alignSelf: 'flex-end' },
    stretch: { marginLeft: '', marginRight: '', alignSelf: 'stretch' }
  }

  // ---------- Befehle vom Renderer ----------
  function kebab(p) { return p.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase() }) }
  function cmd(m) {
    var e = m.id ? byId(m.id) : null
    var s = srcOf(e)
    var edits = { style: 1, text: 1, src: 1, href: 1, delete: 1, duplicate: 1, order: 1, setCode: 1 }
    if (edits[m.cmd] && (!e || !s)) return // Von einem Skript erzeugt: nicht bearbeitbar
    switch (m.cmd) {
      case 'tool': setTool(m.tool); break
      case 'select': select(e); break
      // Auswahl nach dem Neuladen wiederherstellen: erstes Element ist das Hauptelement, die übrigen die Mehrfachauswahl
      case 'selectMany':
        if (!Array.isArray(m.ids)) break
        var picked = m.ids.map(function (x) { return byId(String(x)) }).filter(function (x) { return !!x })
        select(picked[0] || null)
        extra = picked.slice(1).filter(function (x) { return x !== document.body && srcOf(x) })
        multi()
        break
      // Doppelklick auf der Leinwand: das Element an dieser Stelle des Boards wählen
      case 'selectAt': if (Number.isFinite(m.x) && Number.isFinite(m.y)) select(selectable(document.elementFromPoint(m.x, m.y))); break
      case 'hover': place(hoverBox, e); break
      case 'style':
        if (!m.styles) break
        checkpoint()
        ;[e, s].forEach(function (t) {
          for (var k in m.styles) {
            var v = String(m.styles[k] == null ? '' : m.styles[k])
            if (/[<>{};]/.test(v)) continue
            if (v) t.style.setProperty(kebab(k), v)
            else t.style.removeProperty(kebab(k))
          }
          if (!t.getAttribute('style')) t.removeAttribute('style')
        })
        changed()
        break
      // Link-Ziel: anderes Board (boards/<id>.html) oder eine Adresse; nur Links, nur ohne Skript-Schema
      case 'href':
        if (!e || !s || e.tagName !== 'A' || typeof m.value !== 'string' || /^\s*(javascript|data|vbscript):/i.test(m.value)) break
        checkpoint()
        ;[e, s].forEach(function (t) { if (m.value) t.setAttribute('href', m.value); else t.removeAttribute('href') })
        changed()
        break
      case 'text':
        if (!isLeaf(e) || e === document.body) break
        checkpoint()
        e.textContent = String(m.value)
        s.textContent = String(m.value)
        changed()
        break
      case 'src':
        if (e.tagName !== 'IMG' || /^\s*javascript:/i.test(String(m.value))) break
        checkpoint()
        e.setAttribute('src', String(m.value))
        s.setAttribute('src', String(m.value))
        changed()
        break
      case 'delete':
        if (e === document.body) break
        checkpoint()
        var next = selectable(e.parentElement)
        e.remove()
        s.remove()
        changed()
        select(next)
        break
      case 'duplicate':
        if (e === document.body) break
        checkpoint()
        var sc2 = s.cloneNode(true)
        sc2.setAttribute('data-ls-id', freshId())
        s.after(sc2)
        idSource(sc2, {})
        sc2.querySelectorAll('[data-ls-id]').forEach(function (x) { if (q(srcDoc, x.getAttribute('data-ls-id')) !== x) x.setAttribute('data-ls-id', freshId()) })
        var c = e.cloneNode(true)
        c.removeAttribute('data-ls-id')
        c.querySelectorAll('[data-ls-id]').forEach(function (x) { x.removeAttribute('data-ls-id') })
        e.after(c)
        c.setAttribute('data-ls-id', sc2.getAttribute('data-ls-id'))
        match(c, sc2)
        changed()
        select(c)
        break
      case 'order':
        if (e === document.body) break
        function sibOf(x) {
          var y = m.dir < 0 ? x.previousElementSibling : x.nextElementSibling
          while (y && y.matches(SKIP)) y = m.dir < 0 ? y.previousElementSibling : y.nextElementSibling
          return y
        }
        var ssib = sibOf(s)
        if (!ssib) break
        var lsib = byId(ssib.getAttribute('data-ls-id'))
        checkpoint()
        if (m.dir < 0) ssib.before(s)
        else ssib.after(s)
        if (lsib) { if (m.dir < 0) lsib.before(e); else lsib.after(e) }
        changed()
        break
      case 'insert': insert(SHAPES[m.kind] ? m.kind : 'box', e); break
      case 'deleteMany':
      case 'align':
        var list = (Array.isArray(m.ids) ? m.ids : []).slice(0, 200).map(byId).filter(function (x) { return x && x !== document.body && srcOf(x) })
        var st = m.cmd === 'align' ? ALIGN[m.how] : null
        if (!list.length || (m.cmd === 'align' && !st)) break // vor dem Checkpoint prüfen: Wiederholen bleibt erhalten
        checkpoint()
        if (m.cmd === 'deleteMany') {
          var after = selectable(list[0].parentElement)
          list.forEach(function (x) { var sx = srcOf(x); x.remove(); if (sx) sx.remove() })
          changed()
          select(after)
          break
        }
        list.forEach(function (x) {
          ;[x, srcOf(x)].forEach(function (t) {
            for (var k in st) {
              var v = String(st[k] == null ? '' : st[k])
              if (/[<>{};]/.test(v)) continue
              if (v) t.style.setProperty(kebab(k), v)
              else t.style.removeProperty(kebab(k))
            }
            if (!t.getAttribute('style')) t.removeAttribute('style')
          })
        })
        changed()
        multi()
        break
      case 'getCode': if (e) code(e); break
      case 'codeMany':
        post({
          type: 'code', id: '*multi',
          html: (Array.isArray(m.ids) ? m.ids : []).slice(0, 50).map(byId).filter(Boolean).map(function (x) {
            var sx = srcOf(x)
            return sx ? '<!-- ' + x.getAttribute('data-ls-id') + ' -->' + String.fromCharCode(10) + sx.outerHTML : ''
          }).filter(Boolean).join(String.fromCharCode(10))
        })
        break
      case 'setCode':
        var html = String(m.html || '')
        if (e === document.body) {
          checkpoint()
          srcDoc.body.innerHTML = html
          document.body.innerHTML = html
          rematch()
          changed()
          select(document.body)
          break
        }
        var tpl = srcDoc.createElement('template')
        tpl.innerHTML = html.trim()
        var one = tpl.content.children.length === 1 ? tpl.content.firstElementChild : null
        if (!one) { post({ type: 'error', message: L.oneElement }); break }
        checkpoint()
        var keepId = e.getAttribute('data-ls-id')
        if (!one.getAttribute('data-ls-id') || taken(one.getAttribute('data-ls-id')) && one.getAttribute('data-ls-id') !== keepId) one.setAttribute('data-ls-id', keepId)
        s.replaceWith(one)
        var live = document.importNode(one, true)
        e.replaceWith(live)
        rematch()
        changed()
        select(byId(one.getAttribute('data-ls-id')))
        code(byId(one.getAttribute('data-ls-id')))
        break
      case 'getVars': vars(); break
      case 'pins': drawPins(m.pins); break
      case 'setVar':
        if (!/^--[\w-]{1,80}$/.test(String(m.name)) || /[<>{};]/.test(String(m.value))) break
        checkpoint()
        ;[root, srcDoc.documentElement].forEach(function (t) {
          if (m.value === '' || m.value == null) t.style.removeProperty(m.name)
          else t.style.setProperty(m.name, String(m.value))
          if (!t.getAttribute('style')) t.removeAttribute('style')
        })
        changed()
        vars()
        break
      case 'undo':
        if (!undo.length) break
        redo.push(snapshot())
        restore(undo.pop())
        changed()
        break
      case 'redo':
        if (!redo.length) break
        undo.push(snapshot())
        restore(redo.pop())
        changed()
        break
      case 'serialize':
        stopEditing()
        post({ type: 'html', nonce: m.nonce, html: source() })
        break
    }
  }
  window.addEventListener('message', function (ev) {
    if (ev.source !== parentWin || !ev.data || ev.data.__ls !== 1 || typeof ev.data.cmd !== 'string') return
    cmd(ev.data)
  })

  function start() {
    ensureIds()
    setTool('select')
    tree()
    history()
    post({ type: 'ready' })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()`

/** Setzt das Editor-Skript in ein Board-Dokument (vor </body>, sonst ans Ende). */
export function withEditor(html: string): string {
  const src = JSON.stringify(html).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  // Texts the editor shows, in the app language (the script itself is a constant)
  const labels = JSON.stringify({ newText: t('New text'), oneElement: t('The code must be exactly one element.'), page: t('Page') }).replace(/</g, '\\u003c')
  const tag = `<script type="application/json" ${EDITOR_MARK} ${EDITOR_MARK}-src>${src}</script><script ${EDITOR_MARK}>${SCRIPT.replace('__LS_LABELS__', () => labels)}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}
