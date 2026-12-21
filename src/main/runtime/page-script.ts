// Laufzeit-Skript für Live-Artefakte: das Protokoll setzt es nur in HTML-Seiten einer Version mit Manifest ein.
// Es stellt window.alraune.use(name) (und gleichförmig window.claude.use, falls die Seite das nicht selbst belegt) bereit.
// Kein Netz: Die Seite spricht über einen MessageChannel mit der Oberfläche, die jede Anfrage an den Vermittler im
// Hauptprozess gibt. Je Seitenaufruf ein neuer Kanal – nach einer Navigation gilt der alte nicht mehr.
// Antwortet niemand (Vorschaubild, Leinwand), liefert use() nach kurzer Zeit null. In der iPhone-Vorschau antwortet
// die App (mobile/src/lib/artifactRuntime.ts) und reicht nur lesende Anfragen an den Mac.
import { PRODUCT_NAME } from '@shared/brand'
import { EDITOR_MARK } from '../hub/design-editor'
import { SNAPSHOT_RESPONDER } from './page-snapshot'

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
        if (m.type === 'push' && m.push && typeof m.push === 'object') { onPush(m.push); return }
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
        call(server, tool, input, 'watch').then(function (r) {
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
  // ---- Raum (room): Anwesenheit und kurze Ereignisse, nichts wird gespeichert ----
  var rooms = {}
  function safe(fn, a, b) { try { fn(a, b) } catch (e) { setTimeout(function () { throw e }) } }
  // Raumnamen aus Buchstaben, Ziffern, _ . : - (höchstens 64); andere Namen werden zu einer festen Kurzform
  function roomName(n) {
    n = String(n)
    if (/^[A-Za-z0-9_.:-]{1,64}$/.test(n)) return n
    var h = 2166136261
    for (var i = 0; i < n.length; i++) { h ^= n.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
    return 'h-' + h.toString(36) + '-' + n.length
  }
  function makeRoom(name) {
    if (rooms[name]) return rooms[name].api
    var r = { handlers: {}, peerFns: [], peers: [], state: {}, joined: null, left: false }
    function ensure() {
      if (r.left) return Promise.reject(toError({ code: 'invalid_request', message: 'Raum wurde verlassen' }))
      if (!r.joined) r.joined = storeReq({ op: 'room.join', room: name }).catch(function (e) { r.joined = null; throw e })
      return r.joined
    }
    r.api = Object.freeze({
      emit: function (topic, data) { return ensure().then(function () { return storeReq({ op: 'room.emit', room: name, event: String(topic), data: data === undefined ? null : data }) }) },
      on: function (topic, fn) {
        var t = String(topic); (r.handlers[t] = r.handlers[t] || []).push(fn); ensure().catch(function () {})
        return function off() { r.handlers[t] = (r.handlers[t] || []).filter(function (x) { return x !== fn }) }
      },
      presence: function (patch) {
        var next = {}, k
        for (k in r.state) next[k] = r.state[k]
        patch = plain(patch)
        for (k in patch) { if (patch[k] === undefined) delete next[k]; else next[k] = patch[k] }
        r.state = next
        return ensure().then(function () { return storeReq({ op: 'room.presence', room: name, state: next }) })
      },
      onPeers: function (fn) {
        r.peerFns.push(fn); ensure().catch(function () {})
        if (r.peers.length) safe(fn, r.peers.slice())
        return function off() { r.peerFns = r.peerFns.filter(function (x) { return x !== fn }) }
      },
      join: function (n) { return makeRoom(roomName(n)) },
      leave: function () {
        if (r.left) return Promise.resolve(null)
        r.left = true; delete rooms[name]
        return storeReq({ op: 'room.leave', room: name })
      },
      canSendToClaudeSession: function () { return Promise.resolve('unavailable') },
      sendToClaudeSession: function () { throw toError({ code: 'not_granted', message: 'Hier gibt es keine Claude-Sitzung' }) }
    })
    rooms[name] = r
    return r.api
  }
  // ---- Antworten (ask / sample): kurze, gedächtnislose Läufe über die Harness des Betrachters ----
  var asks = {}, askSeq = 0
  function onPush(p) {
    if (p.topic === 'room.event' || p.topic === 'room.peers') {
      var r = rooms[p.room]
      if (!r) return
      if (p.topic === 'room.peers') { r.peers = Array.isArray(p.peers) ? p.peers : []; r.peerFns.slice().forEach(function (fn) { safe(fn, r.peers.slice()) }); return }
      ;(r.handlers[p.event] || []).slice().forEach(function (fn) { safe(fn, p.data, p.from) })
      return
    }
    if (p.topic === 'ask.text' && asks[p.askId] && typeof asks[p.askId] === 'function') safe(asks[p.askId], { text: p.text, delta: p.delta })
  }
  function sample(input, opts) {
    opts = opts || {}
    var messages = typeof input === 'string' ? input : Array.isArray(input) ? input.map(function (m) { return { role: m && m.role, content: m && m.content } }) : null
    if (messages === null) return Promise.reject(toError({ code: 'invalid_request', message: 'input: Text oder [{role, content}]' }))
    var signal = opts.signal
    if (signal && signal.aborted) return Promise.reject(toError({ code: 'cancelled', message: 'Abgebrochen' }))
    var askId = 'a' + (++askSeq) + '-' + Date.now().toString(36)
    asks[askId] = typeof opts.onText === 'function' ? opts.onText : true
    var onAbort = function () { request({ op: 'ask.cancel', askId: askId }) }
    if (signal && signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true })
    var body = { op: 'ask', askId: askId, messages: messages }
    if (typeof opts.system === 'string') body.system = opts.system
    return request(body).then(function (r) {
      delete asks[askId]
      if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort)
      if (!r || !r.ok) { var e = toError(r); if (r && typeof r.text === 'string') e.text = r.text; throw e }
      return r.result
    })
  }
  function stripFence(t) {
    var m = /^\s*\`\`\`[A-Za-z]*\s*\n([\s\S]*?)\n?\`\`\`\s*$/.exec(t)
    return (m ? m[1] : t).trim()
  }
  sample.json = function (input, opts) {
    var note = '\n\nAntworte ausschließlich mit gültigem JSON, ohne Erklärung und ohne Code-Zaun.'
    var withNote = typeof input === 'string' ? input + note : Array.isArray(input) ? input.map(function (m, i) { return i === input.length - 1 && m ? { role: m.role, content: String(m.content) + note } : m }) : input
    return sample(withNote, opts).then(function (r) {
      try { return JSON.parse(stripFence(r.text)) } catch (e) { var err = toError({ code: 'invalid_json', message: 'Die Antwort war kein gültiges JSON' }); err.text = r.text; throw err }
    })
  }
  sample.limits = function () { return storeReq({ op: 'ask.limits' }) }
  Object.freeze(sample)
  // ---- db: Claude-kompatible Sicht auf den Speicher (Momentaufnahmen mit exists/data()) ----
  // Claudes private Pfade data/users/<id>/… liegen hier unter users/<id>/data/… (gleiche Gerade/Ungerade-Teilung)
  function toStorePath(p) {
    var s = String(p).split('/')
    if (s[0] === 'data' && s[1] === 'users' && s.length >= 3) return ['users', s[2], 'data'].concat(s.slice(3)).join('/')
    return String(p)
  }
  function fromStorePath(p) {
    var s = String(p).split('/')
    if (s[0] === 'users' && s[2] === 'data') return ['data', 'users', s[1]].concat(s.slice(3)).join('/')
    return String(p)
  }
  function freeze(v) { if (v && typeof v === 'object') { Object.keys(v).forEach(function (k) { freeze(v[k]) }); Object.freeze(v) } return v }
  var META = Object.freeze({ fromCache: false, hasPendingWrites: false })
  function docSnap(path, d) {
    var data = d ? freeze(JSON.parse(JSON.stringify(d.data))) : undefined
    return Object.freeze({ id: path.slice(path.lastIndexOf('/') + 1), ref: dbDoc(path), exists: !!d, metadata: META, data: function () { return data }, get: function (f) { return data ? data[f] : undefined } })
  }
  function querySnap(list) {
    var docs = list.map(function (d) { return docSnap(fromStorePath(d.path), d) })
    return Object.freeze({ docs: docs, empty: !docs.length, size: docs.length, metadata: META, forEach: function (fn) { docs.forEach(fn) } })
  }
  function dbDoc(path) {
    var ref = store.doc(toStorePath(path))
    return Object.freeze({
      id: path.slice(path.lastIndexOf('/') + 1),
      path: path,
      collection: function (n) { return dbCollection(path + '/' + seg(n), null) },
      get: function () { return ref.get().then(function (d) { return docSnap(path, d) }) },
      set: function (data, opts) { return ref.set(data, opts).then(function () {}) },
      update: function (data) { return ref.update(data).then(function () {}) },
      delete: function () { return ref.delete().then(function () {}) },
      onSnapshot: function (cb, onError) { return ref.onSnapshot(function (d) { cb(docSnap(path, d)) }, onError) }
    })
  }
  function dbCollection(path, q) {
    var ref = q || store.collection(toStorePath(path))
    function wrap(r) { return dbCollection(path, r) }
    return Object.freeze({
      id: path.slice(path.lastIndexOf('/') + 1),
      path: path,
      doc: function (id) { return dbDoc(path + '/' + seg(id)) },
      add: function (data) { return ref.add(data).then(function (d) { return dbDoc(fromStorePath(d.path)) }) },
      where: function (f, op, v) { return wrap(ref.where(f, op, v)) },
      orderBy: function (f, dir) { return wrap(ref.orderBy(f, dir)) },
      limit: function (k) { return wrap(ref.limit(k)) },
      get: function () { return ref.get().then(querySnap) },
      onSnapshot: function (cb, onError) { return ref.onSnapshot(function (list) { cb(querySnap(list)) }, onError) }
    })
  }
  var db = Object.freeze({
    collection: function (p) { return dbCollection(String(p), null) },
    doc: function (p) { return dbDoc(String(p)) }
  })
  var user = Object.freeze({ id: function () { return Promise.resolve(userId) } })
  // ---- fetch: über den Vermittler, nur Adressen aus dem Manifest; Geheimnisse als {{secret:NAME}} in Headern/Körper ----
  function headersIn(h) {
    var out = {}
    if (!h) return out
    if (typeof h.forEach === 'function' && !Array.isArray(h)) { h.forEach(function (v, k) { out[String(k)] = String(v) }); return out }
    if (Array.isArray(h)) { h.forEach(function (p) { if (p && p.length === 2) out[String(p[0])] = String(p[1]) }); return out }
    Object.keys(h).forEach(function (k) { out[k] = String(h[k]) })
    return out
  }
  function makeResponse(r) {
    var hdrs = r.headers || {}
    var bytes = function () {
      if (r.encoding !== 'base64') return new TextEncoder().encode(r.body)
      var bin = atob(r.body), u = new Uint8Array(bin.length)
      for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i)
      return u
    }
    return Object.freeze({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: r.statusText,
      url: r.url,
      redacted: r.redacted || 0,
      headers: Object.freeze({ get: function (n) { var v = hdrs[String(n).toLowerCase()]; return v === undefined ? null : v }, has: function (n) { return String(n).toLowerCase() in hdrs } }),
      text: function () { return Promise.resolve(r.encoding === 'base64' ? new TextDecoder().decode(bytes()) : r.body) },
      json: function () { return this.text().then(function (t) { return JSON.parse(t) }) },
      arrayBuffer: function () { return Promise.resolve(bytes().buffer) }
    })
  }
  var net = Object.freeze({
    fetch: function (url, init) {
      init = init || {}
      var body = init.body
      if (body !== undefined && body !== null && typeof body !== 'string') return Promise.reject(toError({ code: 'invalid_request', message: 'body: nur Text (JSON.stringify für Objekte)' }))
      var req = { op: 'fetch', url: String(url), method: String(init.method || 'GET').toUpperCase(), headers: headersIn(init.headers) }
      if (typeof body === 'string') req.body = body
      return request(req).then(function (r) { if (!r || !r.ok) throw toError(r); return makeResponse(r.result) })
    }
  })
  var apis = { mcp: mcp, store: store, db: db, downloads: downloads, room: makeRoom(''), ask: sample, sample: sample, user: user, fetch: net }
  // Name in der Seite → Fähigkeit im Manifest (db und sample sind Claudes Namen)
  var CAP_OF = { db: 'store', sample: 'ask', user: '*' }
  function use(name) {
    name = String(name)
    return connect().then(function () {
      var cap = CAP_OF[name] || name
      if (!Object.prototype.hasOwnProperty.call(apis, name)) return null
      return cap === '*' ? (caps.length ? apis[name] : null) : caps.indexOf(cap) >= 0 ? apis[name] : null
    })
  }
  var api = Object.freeze({ use: use, version: 1 })
  try { Object.defineProperty(window, 'alraune', { value: api, writable: false, configurable: false }) } catch (e) {}
  if (!('claude' in window)) { try { Object.defineProperty(window, 'claude', { value: api, writable: false, configurable: false }) } catch (e) {} }
  // Lese-Link: fertig gerenderten Stand an die Vorschau geben (nur auf Anfrage des Elternfensters, page-snapshot.ts)
  ${SNAPSHOT_RESPONDER}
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
