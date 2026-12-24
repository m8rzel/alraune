// Board editor: script that the protocol inserts into a board at ?ls-edit=1. It runs in the isolated iframe
// (sandbox without same-origin) and talks to the window above only via postMessage: selection, layers, style and
// text changes, insertion, undo. Every command acts twice: on the visible DOM and on a copy of the
// source (DOMParser, no scripts run there). Only the copy is saved – whatever the board's scripts create at
// runtime never ends up in the HTML. data-ls-id stays in the HTML (stable identifier for selection and comments).
// Saving happens in the renderer via hub.design.change – the script itself writes nothing.
// Trust boundary: the board's scripts run in the same window and can forge messages. They cannot change more than
// the board currently open with them (the renderer only saves this board, checks every message
// and throttles saves) – exactly as much as they are entitled to anyway as the board's content.
import { t } from '@shared/i18n'

/** Marks everything that only the editor inserts; it is removed when saving. */
export const EDITOR_MARK = 'data-ls-editor'

/** Pins and element names: shared by the board editor and the pin script of simple pages (needs MARK) */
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
  // Comment pins: display only (editor marking, never end up in the HTML)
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
  var extra = [] // further selected elements (Shift-click); selected stays the first
  var editing = null
  var direct = false // page view: one click types, no name tag on the selection
  var undo = []
  var redo = []
  var seq = 0
  var root = document.documentElement

  // ---------- Source and IDs ----------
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
  // IDs assigned only here (not saved yet): after a reload they may come out differently
  var autoIds = {}
  // Source: assign missing or duplicate IDs
  function idSource(e, used) {
    var ks = kids(e)
    for (var i = 0; i < ks.length; i++) {
      var id = ks[i].getAttribute('data-ls-id')
      if (!id || id === 'body' || used[id]) { id = freshId(); ks[i].setAttribute('data-ls-id', id); autoIds[id] = 1 }
      used[id] = 1
      idSource(ks[i], used)
    }
  }
  // Map the visible DOM to the source: same tags in the same order; everything else was created by a script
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
    '[' + MARK + '-through]{pointer-events:none!important}' +
    'html[' + MARK + '-direct] [' + MARK + '-box=sel] span{display:none}' +
    '[contenteditable=true]{outline:2px solid #3e63ff!important;outline-offset:2px;cursor:text!important}' +
    // Pages often switch text selection off; without it there is no caret
    '[contenteditable=true],[contenteditable=true] *{cursor:text!important;user-select:text!important;-webkit-user-select:text!important}'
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
  /** Position of the selection in the window: the format bar of the UI follows it */
  function rect() {
    var r = selected && selected !== document.body && selected.isConnected ? selected.getBoundingClientRect() : null
    post({ type: 'rect', rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null })
  }
  function refresh() {
    place(selBox, editing ? null : selected) // while typing the text has its own frame
    rect()
    if (selected && selBox.firstChild) selBox.firstChild.textContent = extra.length ? extra.length + 1 + ' Elemente' : name(selected)
    while (moreBoxes.length < extra.length) moreBoxes.push(box('more'))
    for (var i = 0; i < moreBoxes.length; i++) place(moreBoxes[i], extra[i] || null)
  }
  function multi() {
    extra = extra.filter(function (x) { return x.isConnected && x !== selected })
    refresh()
    post({ type: 'multi', ids: selected && extra.length ? [selected].concat(extra).map(function (x) { return x.getAttribute('data-ls-id') }) : [] })
  }
  /** Shift-click: add the element to the selection or remove it again */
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
      id: e.getAttribute('data-ls-id'), tag: e.tagName.toLowerCase(), label: name(e), isBody: e === document.body, generated: !srcOf(e), textual: isText(e),
      text: isLeaf(e) && e !== document.body ? e.textContent : null,
      src: e.tagName === 'IMG' ? e.getAttribute('src') : null,
      href: e.tagName === 'A' ? e.getAttribute('href') || '' : null,
      styles: {
        color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize, fontWeight: cs.fontWeight, textAlign: cs.textAlign,
        width: cs.width, height: cs.height, padding: cs.padding, margin: cs.margin, borderRadius: cs.borderRadius, opacity: cs.opacity,
        display: cs.display, gap: cs.gap, flexDirection: cs.flexDirection, justifyContent: cs.justifyContent, alignItems: cs.alignItems,
        borderWidth: cs.borderTopWidth, borderColor: cs.borderTopColor, borderStyle: cs.borderTopStyle, fontFamily: cs.fontFamily, fontStyle: cs.fontStyle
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
  // ---------- One element as an undo step ----------
  // Texts and styles only touch one element. Restoring just that one keeps canvases, videos and event handlers of the
  // page's scripts alive, which replacing the whole body would not.
  function attrsOf(x) {
    var out = {}
    for (var i = 0; i < x.attributes.length; i++) if (x.attributes[i].name !== 'contenteditable') out[x.attributes[i].name] = x.attributes[i].value
    return out
  }
  function setAttrs(x, a) {
    Array.prototype.slice.call(x.attributes).forEach(function (at) { if (!(at.name in a)) x.removeAttribute(at.name) })
    for (var k in a) if (x.getAttribute(k) !== a[k]) x.setAttribute(k, a[k])
  }
  function scripts() { return srcDoc.querySelectorAll('script') }
  function capture(e, withHtml, script) {
    var s = srcOf(e)
    return {
      one: e.getAttribute('data-ls-id'), attrs: attrsOf(e), srcAttrs: s ? attrsOf(s) : null,
      html: withHtml ? e.innerHTML : null, src: withHtml && s ? s.innerHTML : null,
      script: script ? Array.prototype.indexOf.call(scripts(), script) : -1, code: script ? script.textContent : null
    }
  }
  function record(step) {
    undo.push(step)
    if (undo.length > 80) undo.shift()
    redo = []
  }
  /** Takes back a step; the result is the opposite step (for redo or undo) */
  function apply(step) {
    if (!step.one) {
      var full = snapshot()
      restore(step)
      return full
    }
    var e = byId(step.one)
    if (!e) return null
    var script = step.script >= 0 ? scripts()[step.script] : null
    var back = capture(e, step.html !== null, script)
    var s = srcOf(e)
    setAttrs(e, step.attrs)
    if (s && step.srcAttrs) setAttrs(s, step.srcAttrs)
    if (step.html !== null) e.innerHTML = step.html
    if (s && step.src !== null) { s.innerHTML = step.src; match(e, s) }
    if (script) script.textContent = step.code
    select(e)
    return back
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
  /** Saved source (without editor additions) */
  function source() { return (hadDoctype ? '<!DOCTYPE html>\n' : '') + srcDoc.documentElement.outerHTML + '\n' }
  function changed() {
    autoIds = {} // the source with all IDs now goes to saving
    refresh()
    tree()
    history()
    // current source along with it: if the editor closes without saving (view switched, window closed), the UI keeps it safe
    post({ type: 'changed', html: source() })
    if (selected) post({ type: 'select', info: info(selected) })
  }
  function select(e, quiet) {
    selected = e && e.isConnected ? e : null
    if (extra.length) { extra = []; multi() }
    refresh()
    post({ type: 'select', info: info(selected) })
  }
  // ---------- Typing right in the page ----------
  var INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DEL|DFN|EM|FONT|I|INS|KBD|LABEL|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR)$/
  var NO_TEXT = /^(IMG|INPUT|TEXTAREA|SELECT|OPTION|HR|CANVAS|VIDEO|AUDIO|IFRAME|OBJECT|EMBED|PROGRESS|METER)$/
  var NBSP = String.fromCharCode(160)
  function norm(x) { return String(x || '').replace(/\s+/g, ' ').trim() }
  function ownText(e) {
    for (var n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true
    return false
  }
  function onlyInline(e) {
    var all = e.querySelectorAll('*')
    for (var i = 0; i < all.length; i++) if (!INLINE.test(all[i].tagName) || generated.has(all[i])) return false
    return true
  }
  /** One text as people see it: a leaf, or text with bold words, links and line breaks in it */
  function isText(e) {
    if (!e || e === document.body || e.namespaceURI !== 'http://www.w3.org/1999/xhtml' || NO_TEXT.test(e.tagName)) return false
    if (!/\S/.test(e.textContent || '')) return false
    return isLeaf(e) || (ownText(e) && onlyInline(e))
  }
  function hits(node, x, y) {
    var r = document.createRange()
    r.selectNodeContents(node)
    var rs = r.getClientRects()
    for (var i = 0; i < rs.length; i++) if (x >= rs[i].left - 4 && x <= rs[i].right + 4 && y >= rs[i].top - 4 && y <= rs[i].bottom + 4) return true
    return false
  }
  function textIn(target, x, y) {
    var e = selectable(target)
    if (!e) return null
    if (isText(e)) {
      // From a bold word or link up to the whole text around it
      while (INLINE.test(e.tagName) && e.parentElement && isText(e.parentElement)) e = e.parentElement
      return { el: e, node: null }
    }
    // Loose text next to an icon or a block: only this text
    for (var n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /\S/.test(n.nodeValue) && hits(n, x, y)) return { el: e, node: n }
    return null
  }
  /** Text at this point, also under empty layers (gradients, click areas) */
  function textAt(target, x, y) {
    var t = target && target.nodeType === 1 ? textIn(target, x, y) : null
    if (t) return t
    var stack = document.elementsFromPoint(x, y)
    for (var i = 0; i < stack.length && i < 12; i++) {
      var e = stack[i]
      if (e.closest('[' + MARK + ']')) continue
      if (NO_TEXT.test(e.tagName) && stack[0] === e) return null // a picture on top stays a picture
      t = textIn(e, x, y)
      if (t && hits(t.node || t.el, x, y)) return t
    }
    return null
  }
  function looseTexts(e) {
    return Array.prototype.filter.call(e.childNodes, function (n) { return n.nodeType === 3 && /\S/.test(n.nodeValue) })
  }
  /** Loose text gets its own element so it can be edited and found again; both sides the same way */
  function wrapLoose(e, node) {
    var s = srcOf(e)
    var i = looseTexts(e).indexOf(node)
    var other = s ? looseTexts(s)[i] : null
    if (!other || norm(other.nodeValue) !== norm(node.nodeValue)) return null
    var id = freshId()
    ;[[document, node], [srcDoc, other]].forEach(function (p) {
      var x = p[0].createElement('span')
      x.setAttribute('data-ls-id', id)
      p[1].parentNode.insertBefore(x, p[1])
      x.appendChild(p[1])
    })
    return byId(id)
  }
  function unwrap(e) {
    ;[srcOf(e), e].forEach(function (x) { if (x) { while (x.firstChild) x.parentNode.insertBefore(x.firstChild, x); x.remove() } })
  }

  // Text a script of the page puts in: editable if it stands in the page's scripts exactly once, as a whole string or
  // between two tags. Anything else would be a guess.
  var QUOTES = '"' + "'" + String.fromCharCode(96)
  function inScript(text) {
    var want = text.trim()
    if (!want) return null
    var found = []
    var list = scripts()
    for (var i = 0; i < list.length; i++) {
      if (list[i].src || list[i].getAttribute('src')) continue
      var code = list[i].textContent
      var forms = [want]
      ;[want.replace(/'/g, "\\'"), want.replace(/"/g, '\\"'), want.replace(/&/g, '&amp;')].forEach(function (f) { if (forms.indexOf(f) < 0) forms.push(f) })
      forms.forEach(function (f) {
        for (var p = code.indexOf(f); p >= 0; p = code.indexOf(f, p + 1)) {
          var before = /(\S)\s*$/.exec(code.slice(Math.max(0, p - 200), p))
          var after = /^\s*(\S)/.exec(code.slice(p + f.length, p + f.length + 200))
          if (!before || !after) continue
          var quoted = QUOTES.indexOf(before[1]) >= 0 && before[1] === after[1]
          if (quoted || (before[1] === '>' && after[1] === '<')) found.push({ script: list[i], start: p, len: f.length, quote: quoted ? before[1] : '' })
        }
      })
    }
    return found.length === 1 ? found[0] : null
  }
  function forScript(text, quote) {
    var tick = String.fromCharCode(96)
    var v = text.replace(/\s+/g, ' ').trim()
    if (quote) {
      v = v.replace(/\\/g, '\\\\').split(quote).join('\\' + quote)
      if (quote === tick) v = v.split('$').join('\\$')
      return v.replace(/<\//g, '<\\/')
    }
    // Markup inside a string whose quotes are unknown: as entities
    return v.replace(/[&<>"'\\$]/g, function (c) { return '&#' + c.charCodeAt(0) + ';' }).split(tick).join('&#96;')
  }

  var typing = null // { before, step, recorded, script, wrapped } while editing is set
  var typeTimer = null
  function cannotType(e, node) {
    var e2 = node ? null : e
    post({ type: 'scripted', id: e.getAttribute('data-ls-id'), text: norm(node ? node.nodeValue : e.textContent).slice(0, 200), html: String((e2 || e).outerHTML || '').slice(0, 2000) })
  }
  /** Layers above the text let the mouse through while typing, otherwise neither caret nor marking would work there */
  var covers = []
  function uncover(e, x, y) {
    var stack = document.elementsFromPoint(x, y)
    for (var i = 0; i < stack.length; i++) {
      if (stack[i] === e || e.contains(stack[i]) || stack[i].contains(e)) break
      stack[i].setAttribute(MARK + '-through', '')
      covers.push(stack[i])
    }
  }
  /** Caret into the text: at the clicked point, or everything selected */
  function type(hit, x, y, all) {
    stopEditing()
    var e = hit.el
    var wrapped = false
    var script = null
    if (hit.node) {
      var w = srcOf(e) ? wrapLoose(e, hit.node) : null
      if (!w) { select(e); cannotType(e, hit.node); return false }
      e = w
      wrapped = true
    } else {
      var s = srcOf(e)
      if (!s || norm(s.textContent) !== norm(e.textContent)) {
        script = isLeaf(e) ? inScript(e.textContent) : null
        if (!script) { select(e); cannotType(e, null); return false }
      }
    }
    typing = { before: e.innerHTML, step: capture(e, true, script ? script.script : null), recorded: false, script: script, wrapped: wrapped }
    editing = e
    post({ type: 'editing', on: true })
    select(e)
    place(hoverBox, null)
    e.setAttribute('contenteditable', 'true')
    e.focus({ preventScroll: true })
    uncover(e, x, y)
    var r = all ? null : document.caretRangeFromPoint(x, y)
    if (!r || !e.contains(r.startContainer)) {
      r = document.createRange()
      r.selectNodeContents(e)
      if (!all) r.collapse(false)
    }
    var sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(r)
    caret()
    return true
  }
  /** Live text → source: attributes come from the source, so nothing a script set at runtime gets saved */
  function toSource(e, s) {
    var c = e.cloneNode(true)
    var seen = {}
    c.querySelectorAll('*').forEach(function (x) {
      var id = x.getAttribute('data-ls-id')
      if (!id) return
      var o = seen[id] ? null : s.querySelector('[data-ls-id="' + id + '"]')
      seen[id] = 1
      if (o && o.tagName === x.tagName) {
        var href = x.tagName === 'A' ? x.getAttribute('href') : null
        setAttrs(x, attrsOf(o))
        if (href !== null) x.setAttribute('href', href)
      } else x.removeAttribute('data-ls-id')
    })
    // Chromium writes some typed spaces as non-breaking ones
    if (s.textContent.indexOf(NBSP) < 0) {
      var walk = document.createTreeWalker(c, 4)
      while (walk.nextNode()) if (walk.currentNode.nodeValue.indexOf(NBSP) >= 0) walk.currentNode.nodeValue = walk.currentNode.nodeValue.split(NBSP).join(' ')
    }
    s.innerHTML = c.innerHTML
    idSource(s, {})
    match(e, s)
  }
  /** Takes over what has been typed so far without ending the typing */
  function syncTyping() {
    if (typeTimer) clearTimeout(typeTimer)
    typeTimer = null
    if (!editing || editing.innerHTML === typing.before) return false
    if (!typing.recorded) { record(typing.step); typing.recorded = true }
    if (typing.script) {
      var h = typing.script
      var v = forScript(editing.textContent, h.quote)
      var code = h.script.textContent
      h.script.textContent = code.slice(0, h.start) + v + code.slice(h.start + h.len)
      h.len = v.length
    } else toSource(editing, srcOf(editing))
    typing.before = editing.innerHTML
    return true
  }
  function stopEditing() {
    if (!editing) return
    var e = editing
    var did = syncTyping()
    var touched = typing.recorded
    var wrapped = typing.wrapped
    editing = null
    typing = null
    savedRange = null
    post({ type: 'editing', on: false })
    post({ type: 'caret', state: null })
    e.removeAttribute('contenteditable')
    covers.forEach(function (c) { c.removeAttribute(MARK + '-through') })
    covers = []
    getSelection().removeAllRanges()
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur()
    if (wrapped && !touched) {
      var p = e.parentElement
      unwrap(e)
      select(p)
    } else if (did) changed()
    else refresh()
  }
  document.addEventListener('input', function (ev) {
    if (!editing || !editing.contains(ev.target)) return
    ev.stopPropagation()
    rect()
    if (typeTimer) clearTimeout(typeTimer)
    typeTimer = setTimeout(function () { if (syncTyping()) changed() }, 700)
  }, true)

  // ---------- Format the marked words ----------
  var savedRange = null
  function linkAt() {
    var s = getSelection()
    var n = s.rangeCount ? s.getRangeAt(0).startContainer : null
    var a = n ? (n.nodeType === 1 ? n : n.parentElement) : null
    a = a ? a.closest('a') : null
    return a && editing && editing.contains(a) ? a : null
  }
  function caret() {
    var s = getSelection()
    if (!editing || !s.rangeCount || !editing.contains(s.getRangeAt(0).commonAncestorContainer)) return
    savedRange = s.getRangeAt(0).cloneRange()
    var a = linkAt()
    post({ type: 'caret', state: {
      range: !s.isCollapsed, plain: !!typing.script, bold: document.queryCommandState('bold'), italic: document.queryCommandState('italic'),
      href: a ? a.getAttribute('href') || '' : null
    } })
  }
  document.addEventListener('selectionchange', caret)
  function format(what, value) {
    if (!editing || typing.script) return
    var s = getSelection()
    window.focus()
    editing.focus({ preventScroll: true })
    if (savedRange) { s.removeAllRanges(); s.addRange(savedRange) }
    var whole = s.isCollapsed
    if (what === 'link') {
      if (value && /^\s*(javascript|data|vbscript):/i.test(value)) return
      var a = linkAt()
      if (a && a !== editing) {
        if (value) a.setAttribute('href', value)
        else unwrapLive(a)
      } else if (a) { if (value) { a.setAttribute('href', value); var sa = srcOf(a); if (sa) sa.setAttribute('href', value) } }
      else if (value) {
        if (whole) s.selectAllChildren(editing)
        document.execCommand('createLink', false, value)
      }
    } else {
      if (whole) s.selectAllChildren(editing)
      document.execCommand(what === 'italic' ? 'italic' : 'bold')
    }
    if (whole && s.rangeCount) s.collapseToEnd()
    if (syncTyping()) changed()
    caret()
  }
  function unwrapLive(x) { while (x.firstChild) x.parentNode.insertBefore(x.firstChild, x); x.remove() }
  // Shapes to insert: tag, style, text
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
    if (n.scrollIntoView) n.scrollIntoView({ block: 'nearest' }) // make the inserted element visible (e.g. at the bottom of the page)
    setTool('select')
    post({ type: 'tool', tool: 'select' })
  }
  function setTool(t) {
    tool = t === 'text' || t === 'box' || t === 'comment' ? t : 'select'
    root.setAttribute(MARK + '-tool', tool)
  }

  // ---------- Mouse and keyboard in the board ----------
  document.addEventListener('mousemove', function (ev) {
    if (editing && editing.contains(ev.target)) { place(hoverBox, null); return }
    var over = direct && tool === 'select' ? textAt(ev.target, ev.clientX, ev.clientY) : null
    place(hoverBox, over ? over.el : selectable(ev.target))
  }, true)
  document.addEventListener('scroll', function () { if (direct) post({ type: 'scroll', y: Math.round(window.scrollY) }) }, true)
  document.addEventListener('mouseleave', function () { place(hoverBox, null) }, true)
  function swallow(ev) {
    if (editing && editing.contains(ev.target)) return false
    ev.preventDefault()
    ev.stopPropagation()
    return true
  }
  document.addEventListener('mousedown', function (ev) {
    if (editing && !editing.contains(ev.target)) stopEditing()
    if (!swallow(ev)) ev.stopPropagation() // sets the caret, but the page does not react to it
  }, true)
  // The page's own handlers (sliders, menus) stay quiet while editing
  ;['pointerdown', 'pointerup', 'mouseup', 'touchstart', 'touchend', 'keyup', 'keypress'].forEach(function (k) {
    document.addEventListener(k, function (ev) { ev.stopPropagation() }, true)
  })
  document.addEventListener('click', function (ev) {
    if (editing && editing.contains(ev.target)) { ev.preventDefault(); ev.stopPropagation(); return } // no link, no button
    swallow(ev)
    var pinEl = ev.target && ev.target.closest ? ev.target.closest('[' + MARK + '-pin]') : null
    if (pinEl) { post({ type: 'pinClick', id: pinEl.getAttribute(MARK + '-pin'), cx: ev.clientX, cy: ev.clientY }); return }
    var e = selectable(ev.target)
    if (tool === 'comment') {
      // Position in the document; the element is only a hint for the harness
      var src = e && e !== document.body ? srcOf(e) : null
      post({ type: 'pin', anchor: src ? e.getAttribute('data-ls-id') : null, target: e && e !== document.body ? targetName(e) : null, x: ev.pageX, y: ev.pageY, cx: ev.clientX, cy: ev.clientY })
      return
    }
    if (tool === 'text' || tool === 'box') return insert(tool, e)
    if (ev.shiftKey) return toggle(e)
    // Page: one click and type. Board: the first click selects, another one on the same text types
    var hit = textAt(ev.target, ev.clientX, ev.clientY)
    if (hit && (direct || (ev.detail < 2 && selected && selected !== document.body && hit.el.contains(selected)))) { type(hit, ev.clientX, ev.clientY, false); return }
    // Text under an empty layer: the text is meant, not the layer
    select(hit && e && !e.contains(hit.el) && !hit.el.contains(e) ? hit.el : e)
  }, true)
  document.addEventListener('dblclick', function (ev) {
    if (!swallow(ev)) { ev.stopPropagation(); return }
    if (tool !== 'select') return
    var hit = textAt(ev.target, ev.clientX, ev.clientY)
    var e = selectable(ev.target)
    // An empty box can be typed into as well
    if (!hit && e && e !== document.body && isLeaf(e) && srcOf(e) && e.namespaceURI === 'http://www.w3.org/1999/xhtml' && !NO_TEXT.test(e.tagName)) hit = { el: e, node: null }
    if (hit) type(hit, ev.clientX, ev.clientY, true)
  }, true)
  // Pasted text takes on the look of the place it lands in
  document.addEventListener('paste', function (ev) {
    if (!editing) return
    ev.preventDefault()
    ev.stopPropagation()
    var text = ev.clipboardData ? ev.clipboardData.getData('text/plain') : ''
    if (typing.script) { document.execCommand('insertText', false, text.replace(/\s+/g, ' ')); return }
    text.replace(/\r/g, '').replace(/\n+$/, '').split('\n').forEach(function (line, i) {
      if (i) document.execCommand('insertLineBreak')
      if (line) document.execCommand('insertText', false, line)
    })
  }, true)
  ;['drop', 'dragstart'].forEach(function (k) { document.addEventListener(k, function (ev) { ev.preventDefault(); ev.stopPropagation() }, true) })
  ;['submit', 'auxclick', 'contextmenu'].forEach(function (k) { document.addEventListener(k, swallow, true) })
  document.addEventListener('keydown', function (ev) {
    ev.stopPropagation() // typing must not turn the page's slides or trigger its shortcuts
    if (editing) {
      var cmdKey = ev.metaKey || ev.ctrlKey
      if (ev.isComposing) return
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (!ev.shiftKey || typing.script))) { ev.preventDefault(); stopEditing() }
      else if (cmdKey && /^[biu]$/i.test(ev.key)) { ev.preventDefault(); if (/^[bi]$/i.test(ev.key)) format(ev.key.toLowerCase() === 'b' ? 'bold' : 'italic') }
      // Buttons would take the space bar as a press
      else if (ev.key === ' ' && !cmdKey && editing.closest('button,summary')) { ev.preventDefault(); document.execCommand('insertText', false, ' ') }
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
      if (!selected) post({ type: 'key', key: 'Escape' }) // nothing selected: back to the canvas
      else select(selected !== document.body ? selectable(selected.parentElement) : null)
      return
    }
    if (!mod && !ev.altKey) post({ type: 'key', key: ev.key })
  }, true)

  // ---------- Adjustments (CSS variables) and code ----------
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

  // Align within the parent (flow layout): margins for blocks, align-self for flex children
  var ALIGN = {
    left: { marginLeft: '0', marginRight: 'auto', alignSelf: 'flex-start' },
    center: { marginLeft: 'auto', marginRight: 'auto', alignSelf: 'center' },
    right: { marginLeft: 'auto', marginRight: '0', alignSelf: 'flex-end' },
    stretch: { marginLeft: '', marginRight: '', alignSelf: 'stretch' }
  }

  // ---------- Commands from the renderer ----------
  function kebab(p) { return p.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase() }) }
  /** These leave the caret where it is; everything else ends the typing first */
  var WHILE_TYPING = { format: 1, hover: 1, pins: 1, getCode: 1, codeMany: 1, getVars: 1, serialize: 1, direct: 1, scrollTo: 1 }
  function cmd(m) {
    if (editing && !WHILE_TYPING[m.cmd]) {
      if (m.cmd === 'style' && m.id === editing.getAttribute('data-ls-id')) syncTyping()
      else stopEditing()
    }
    var e = m.id ? byId(m.id) : null
    var s = srcOf(e)
    var edits = { style: 1, text: 1, src: 1, href: 1, delete: 1, duplicate: 1, order: 1, setCode: 1 }
    if (edits[m.cmd] && (!e || !s)) return // Created by a script: not editable
    switch (m.cmd) {
      case 'tool': setTool(m.tool); break
      case 'format': format(m.what, String(m.value || '')); break
      // Page: a single click types right away
      case 'direct': direct = !!m.on; if (direct) root.setAttribute(MARK + '-direct', ''); else root.removeAttribute(MARK + '-direct'); break
      case 'scrollTo': if (Number.isFinite(m.y)) window.scrollTo({ top: m.y, behavior: 'instant' }); break
      case 'select': select(e); break
      // Restore the selection after a reload: the first element is the main element, the rest the multi-selection
      case 'selectMany':
        if (!Array.isArray(m.ids)) break
        var picked = m.ids.map(function (x) { return byId(String(x)) }).filter(function (x) { return !!x })
        select(picked[0] || null)
        extra = picked.slice(1).filter(function (x) { return x !== document.body && srcOf(x) })
        multi()
        break
      // Double-click on the canvas or a slide: type into the text at this position, otherwise select the element there
      case 'selectAt':
        if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) break
        var top = document.elementFromPoint(m.x, m.y)
        var there = textAt(top, m.x, m.y)
        if (there) type(there, m.x, m.y, true)
        else select(selectable(top))
        break
      case 'hover': place(hoverBox, e); break
      case 'style':
        if (!m.styles) break
        record(capture(e, false, null))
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
      // Link target: another board (boards/<id>.html) or an address; links only, only without a script scheme
      case 'href':
        if (!e || !s || e.tagName !== 'A' || typeof m.value !== 'string' || /^\s*(javascript|data|vbscript):/i.test(m.value)) break
        record(capture(e, false, null))
        ;[e, s].forEach(function (t) { if (m.value) t.setAttribute('href', m.value); else t.removeAttribute('href') })
        changed()
        break
      case 'text':
        if (!isLeaf(e) || e === document.body) break
        record(capture(e, true, null))
        e.textContent = String(m.value)
        s.textContent = String(m.value)
        changed()
        break
      case 'src':
        if (e.tagName !== 'IMG' || /^\s*javascript:/i.test(String(m.value))) break
        record(capture(e, false, null))
        ;[e, s].forEach(function (t) {
          // Other sizes of the old picture would win over the new address
          t.removeAttribute('srcset')
          t.setAttribute('src', String(m.value))
        })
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
        if (!list.length || (m.cmd === 'align' && !st)) break // check before the checkpoint: redo stays available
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
        var undone = apply(undo.pop())
        if (undone) redo.push(undone)
        changed()
        break
      case 'redo':
        if (!redo.length) break
        var redone = apply(redo.pop())
        if (redone) undo.push(redone)
        changed()
        break
      case 'serialize':
        syncTyping() // saving goes on in the background, the caret stays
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

/** Inserts the editor script into a board document (before </body>, otherwise at the end). */
export function withEditor(html: string): string {
  const src = JSON.stringify(html).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  // Texts the editor shows, in the app language (the script itself is a constant)
  const labels = JSON.stringify({ newText: t('New text'), oneElement: t('The code must be exactly one element.'), page: t('Page') }).replace(/</g, '\\u003c')
  const tag = `<script type="application/json" ${EDITOR_MARK} ${EDITOR_MARK}-src>${src}</script><script ${EDITOR_MARK}>${SCRIPT.replace('__LS_LABELS__', () => labels)}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}
