// Laufzeit-Skript für Live-Artefakte: das Protokoll setzt es nur in HTML-Seiten einer Version mit Manifest ein.
// Es stellt window.alraune.use(name) (und gleichförmig window.claude.use, falls die Seite das nicht selbst belegt) bereit.
// Kein Netz: Die Seite spricht über einen MessageChannel mit der Oberfläche, die jede Anfrage an den Vermittler im
// Hauptprozess gibt. Je Seitenaufruf ein neuer Kanal – nach einer Navigation gilt der alte nicht mehr.
// Antwortet niemand (Vorschaubild, Leinwand, iPhone), liefert use() nach kurzer Zeit null.
import { PRODUCT_NAME } from '@shared/brand'
import { EDITOR_MARK } from '../hub/design-editor'

export const RUNTIME_MARK = 'data-ls-runtime'

export const RUNTIME_SCRIPT = String.raw`(function () {
  if (window.__lsRuntime) return
  window.__lsRuntime = true
  var parentWin = window.parent
  var port = null, ready = null, seq = 0, pending = {}, caps = [], userId = null, listeners = [], storeTimer = null
  function connect() {
    if (ready) return ready
    ready = new Promise(function (resolve) {
      var done = false
      var finish = function (ok) { if (done) return; done = true; clearTimeout(timer); resolve(ok) }
      var timer = setTimeout(function () { finish(false) }, 4000)
      var ch
      try { ch = new MessageChannel() } catch (e) { return finish(false) }
      ch.port1.onmessage = function (ev) {
        var m = ev.data
        if (!m || typeof m !== 'object') return
        if (m.type === 'hello') { caps = Array.isArray(m.capabilities) ? m.capabilities.slice() : []; userId = typeof m.userId === 'string' ? m.userId : null; port = ch.port1; finish(true); return }
        if (m.type === 'event' && m.topic === 'store') { clearTimeout(storeTimer); storeTimer = setTimeout(refreshListeners, 80); return }
        if (m.type === 'reply' && typeof m.id === 'number' && pending[m.id]) { var p = pending[m.id]; delete pending[m.id]; p(m.reply) }
      }
      ch.port1.start()
      try { parentWin.postMessage({ __ls: 1, type: 'runtime', v: 1 }, '*', [ch.port2]) } catch (e) { finish(false) }
    })
    return ready
  }
  function request(body) {
    return connect().then(function () {
      if (!port) return { ok: false, code: 'unavailable', message: 'Hier gibt es keine Verbindung zu ${JSON.stringify(PRODUCT_NAME).slice(1, -1)}' }
      return new Promise(function (resolve) { var id = ++seq; pending[id] = resolve; port.postMessage({ type: 'request', id: id, body: body }) })
    })
  }
  function toError(r) {
    r = r || {}
    var e = new Error(typeof r.message === 'string' ? r.message : 'Unbekannter Fehler')
    e.code = typeof r.code === 'string' ? r.code : 'unavailable'
    if (r.server) e.server = r.server
    return e
  }
  function plain(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {} }
  function call(server, tool, input, cache) {
    return request({ op: 'callTool', server: String(server), tool: String(tool), input: plain(input), cache: cache })
  }
  var mcp = Object.freeze({
    callTool: function (server, tool, input) {
      return call(server, tool, input, 'fresh').then(function (r) { if (!r || !r.ok) throw toError(r); return r.result })
    },
    listTools: function (server) {
      return request({ op: 'listTools', server: server == null ? undefined : String(server) }).then(function (r) { if (!r || !r.ok) throw toError(r); return r.result })
    },
    watchTool: function (server, tool, input, handler, opts) {
      var every = Math.max(10000, Number(opts && opts.refetchInterval) || 30000)
      var stopped = false, timer = null, last = null, lastStale = true
      function emit(result, meta) {
        // gleiche Daten nur melden, wenn aus dem gespeicherten Stand ein frischer wird
        var key = JSON.stringify(result)
        if (!meta.error && key === last && (meta.stale || !lastStale)) return
        if (!meta.error) { last = key; lastStale = meta.stale }
        try { handler(result, meta) } catch (e) { setTimeout(function () { throw e }) }
      }
      function tick() {
        if (stopped) return
        call(server, tool, input, 'fresh').then(function (r) {
          if (stopped) return
          if (r && r.ok) emit(r.result, { stale: false, cachedAt: null, error: null })
          else emit(null, { stale: true, cachedAt: null, error: toError(r) })
        }).then(function () { if (!stopped) timer = setTimeout(tick, every) })
      }
      call(server, tool, input, 'only').then(function (r) {
        if (!stopped && r && r.ok && r.cachedAt) emit(r.result, { stale: true, cachedAt: r.cachedAt, error: null })
      }).then(tick)
      return function unsubscribe() { stopped = true; clearTimeout(timer) }
    }
  })
  function unwrap(r) { if (!r || !r.ok) throw toError(r); return r.result }
  function storeReq(body) { return request(body).then(unwrap) }
  function seg(v) { return String(v) }
  // onSnapshot: sofort lesen, danach bei jeder Änderung (eigene Geräte, andere Fenster, Abgleich) erneut – nur Neues melden
  function listen(read, cb, onError) {
    var l = { last: null, stopped: false }
    l.run = function () {
      read().then(function (v) {
        if (l.stopped) return
        var key = JSON.stringify(v)
        if (key === l.last) return
        l.last = key
        try { cb(v) } catch (e) { setTimeout(function () { throw e }) }
      }, function (e) { if (!l.stopped && typeof onError === 'function') onError(e) })
    }
    listeners.push(l)
    l.run()
    return function unsubscribe() { l.stopped = true; listeners = listeners.filter(function (x) { return x !== l }) }
  }
  function refreshListeners() { listeners.slice().forEach(function (l) { l.run() }) }
  function docRef(path) {
    return Object.freeze({
      id: path.slice(path.lastIndexOf('/') + 1),
      path: path,
      collection: function (name) { return collectionRef(path + '/' + seg(name), null) },
      get: function () { return storeReq({ op: 'store.get', path: path }) },
      set: function (data, opts) { return storeReq({ op: 'store.set', path: path, data: plain(data), merge: !!(opts && opts.merge) }) },
      update: function (data) { return storeReq({ op: 'store.set', path: path, data: plain(data), merge: true }) },
      delete: function () { return storeReq({ op: 'store.delete', path: path }) },
      onSnapshot: function (cb, onError) { return listen(function () { return storeReq({ op: 'store.get', path: path }) }, cb, onError) }
    })
  }
  function collectionRef(path, q) {
    q = q || { where: [], orderBy: [], limit: 0 }
    function next(change) { var n = { where: q.where.slice(), orderBy: q.orderBy.slice(), limit: q.limit }; change(n); return collectionRef(path, n) }
    function query() { return storeReq({ op: 'store.query', collection: path, query: q }) }
    return Object.freeze({
      id: path.slice(path.lastIndexOf('/') + 1),
      path: path,
      doc: function (id) { return docRef(path + '/' + seg(id)) },
      add: function (data) { return storeReq({ op: 'store.add', collection: path, data: plain(data) }) },
      where: function (field, op, value) { return next(function (n) { n.where.push([String(field), String(op), value]) }) },
      orderBy: function (field, dir) { return next(function (n) { n.orderBy.push([String(field), dir === 'desc' ? 'desc' : 'asc']) }) },
      limit: function (k) { return next(function (n) { n.limit = Number(k) || 0 }) },
      get: query,
      onSnapshot: function (cb, onError) { return listen(query, cb, onError) }
    })
  }
  var store = Object.freeze({
    collection: function (name) { return collectionRef(seg(name), null) },
    doc: function (path) { return docRef(String(path)) },
    user: Object.freeze({ id: function () { return userId } })
  })
  function bytesOf(content) {
    if (typeof content === 'string') return Promise.resolve(content)
    if (content instanceof Uint8Array) return Promise.resolve(content)
    if (content instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(content))
    if (typeof Blob !== 'undefined' && content instanceof Blob) return content.arrayBuffer().then(function (b) { return new Uint8Array(b) })
    return Promise.resolve(JSON.stringify(content, null, 2))
  }
  var downloads = Object.freeze({
    save: function (filename, content, opts) {
      return bytesOf(content).then(function (data) {
        return storeReq({ op: 'download', filename: String(filename), data: data, mimeType: opts && opts.mimeType ? String(opts.mimeType) : undefined })
      })
    }
  })
  var apis = { mcp: mcp, store: store, downloads: downloads }
  function use(name) {
    return connect().then(function () { return caps.indexOf(String(name)) >= 0 && apis[name] ? apis[name] : null })
  }
  var api = Object.freeze({ use: use, version: 1 })
  try { Object.defineProperty(window, 'alraune', { value: api, writable: false, configurable: false }) } catch (e) {}
  if (!('claude' in window)) { try { Object.defineProperty(window, 'claude', { value: api, writable: false, configurable: false }) } catch (e) {} }
})()`

/** Setzt das Laufzeit-Skript an den Anfang der Seite (vor deren eigene Skripte), sonst an den Anfang des Dokuments. */
export function withRuntime(html: string): string {
  const tag = `<script ${EDITOR_MARK} ${RUNTIME_MARK}>${RUNTIME_SCRIPT}</script>`
  const m = /<head[^>]*>/i.exec(html)
  if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length)
  const d = /<!doctype[^>]*>/i.exec(html)
  if (d) return html.slice(0, d.index + d[0].length) + tag + html.slice(d.index + d[0].length)
  return tag + html
}

/**
 * Navigation eines Unterrahmens: Eine Live-Seite darf ihren Rahmen nur innerhalb desselben Artefakts und derselben
 * Version (@v<n> gleich) bewegen – sonst könnte sie Daten über die Adresse nach außen tragen oder fremdem Code den
 * Kanal überlassen. true = abbrechen.
 */
export function blockRuntimeNavigation(fromUrl: string, toUrl: string, fromHasManifest: boolean): boolean {
  if (!fromHasManifest) return false
  let from: URL, to: URL
  try {
    from = new URL(fromUrl)
    to = new URL(toUrl)
  } catch {
    return true
  }
  if (to.protocol !== from.protocol || to.hostname !== from.hostname) return true
  const ver = (u: URL) => /^\/@v(\d+)(?:\/|$)/.exec(u.pathname)?.[1] ?? null
  return ver(from) !== ver(to)
}
