// Seitenleiste: je Thread, der gerade den Browser nutzt, eine Karte mit aktuellem Schritt, Vorschaubildern, Verlauf,
// Stopp-Knopf und einem Feld für eine Nachricht an den Thread.
import { connectUi, el, logo, syncToolbarIcon } from './client.js'
import { metaLine, orderSessions, relTime, shortUrl, statusPill } from './lib.js'

const main = document.getElementById('main')
document.getElementById('logo').replaceWith(logo())
syncToolbarIcon()
let current = { app: null, reason: 'connecting', sessions: [] }
let windowId = null
const cards = new Map()
let list = null
let placeholder = null

chrome.windows.getCurrent().then((w) => {
  windowId = w.id
  render()
})

const api = connectUi((s) => {
  current = s
  render()
})

const CURSOR_SVG =
  '<svg class="cursor" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 1.8 13.6 7.3 8.4 8.6 6.1 13.7Z" fill="#3E63FF" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>'

function svg(markup) {
  const t = document.createElement('template')
  t.innerHTML = markup // fester Text aus dieser Datei, keine Daten
  return t.content.firstElementChild
}

function makeCard(key) {
  const c = {}
  c.title = el('div', { class: 'card-title' })
  c.chipText = el('span')
  c.chip = el('span', { class: 'chip' }, el('span', { class: 'dot' }), c.chipText)
  c.meta = el('div', { class: 'meta' })
  c.nowText = el('div', { class: 'now-text' })
  c.nowUrl = el('div', { class: 'now-url' })
  c.now = el('div', { class: 'now' }, svg(CURSOR_SVG), el('div', { style: 'min-width:0;flex:1' }, c.nowText, c.nowUrl))
  c.thumbs = el('div', { class: 'thumbs' })
  c.steps = el('ol', { class: 'steps', 'aria-label': 'Letzte Schritte' })
  c.note = el('div', { class: 'note', hidden: true, role: 'status' })
  const say = (text, error = false) => {
    c.note.hidden = !text
    c.note.textContent = text
    c.note.dataset.error = String(error)
  }
  c.stop = el('button', {
    class: 'btn stop',
    onclick: async () => {
      c.stop.disabled = true
      say('Stoppe …')
      const r = await api.request({ type: 'stop', key })
      say(r.ok ? 'Gestoppt. Der Thread wartet auf dich in Alraune.' : r.error || 'Stoppen ging nicht', !r.ok)
      c.stop.disabled = false
    }
  })
  c.stop.append(svg('<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor"/></svg>'), 'Stopp')
  c.focus = el('button', {
    class: 'btn',
    text: 'Fenster zeigen',
    onclick: async () => {
      const r = await api.request({ type: 'focus', key })
      if (!r.ok) say(r.error || 'Fenster nicht gefunden', true)
    }
  })
  c.input = el('textarea', { rows: 1, placeholder: 'Nachricht an den Thread …', 'aria-label': 'Nachricht an den Thread' })
  c.send = el('button', { class: 'btn primary', text: 'Senden' })
  const send = async () => {
    const text = c.input.value.trim()
    if (!text || !c.threadId) return
    c.send.disabled = true
    const r = await api.request({ type: 'message', threadId: c.threadId, text })
    c.send.disabled = false
    if (r.ok) {
      c.input.value = ''
      autosize()
      say('An den Thread übergeben 👀')
    } else say(r.error || 'Senden ging nicht', true)
  }
  const autosize = () => {
    c.input.style.height = 'auto'
    c.input.style.height = Math.min(c.input.scrollHeight + 2, 120) + 'px'
  }
  c.input.addEventListener('input', autosize)
  c.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      void send()
    }
  })
  c.send.addEventListener('click', () => void send())
  c.reply = el('div', { class: 'reply' }, c.input, c.send)
  c.root = el(
    'article',
    { class: 'card' },
    el('div', { class: 'card-top' }, c.title, c.chip),
    c.meta,
    c.now,
    c.thumbs,
    c.steps,
    el('div', { class: 'actions' }, c.stop, c.focus),
    c.reply,
    c.note
  )
  c.thumbKey = ''
  return c
}

function updateCard(c, s) {
  c.threadId = s.threadId
  c.root.dataset.here = String(windowId !== null && s.chromeWindowId === windowId)
  c.title.textContent = s.threadTitle
  c.chip.dataset.running = String(!!s.running)
  c.chipText.textContent = s.running ? 'arbeitet' : 'pausiert'
  c.meta.textContent = metaLine(s)
  c.nowText.textContent = s.step || 'Wartet auf den nächsten Schritt'
  c.nowUrl.textContent = shortUrl(s.url)
  c.nowUrl.title = s.url || ''
  const tk = s.thumbnails.join('|').length + ':' + s.thumbnails.length
  if (tk !== c.thumbKey) {
    c.thumbKey = tk
    c.thumbs.replaceChildren(...s.thumbnails.slice(-4).map((src) => el('img', { src, alt: 'Bildschirmfoto des Agenten' })))
  }
  c.thumbs.hidden = !s.thumbnails.length
  c.steps.replaceChildren(
    ...[...s.steps]
      .reverse()
      .slice(0, 6)
      .map((st) => el('li', {}, el('span', { text: st.text, title: st.text }), el('time', { datetime: st.at, text: relTime(st.at) })))
  )
  c.stop.hidden = !s.running && !s.threadId
  c.reply.hidden = !s.threadId
}

function emptyView() {
  const pill = statusPill(current)
  const img = el('img', { src: 'icons/k1.svg', alt: '' })
  if (matchMedia('(prefers-color-scheme: dark)').matches) img.src = 'icons/k1-dark.svg'
  if (current.app) {
    return el(
      'div',
      { class: 'empty' },
      img,
      el('h2', { text: 'Gerade arbeitet kein Agent im Browser' }),
      el('p', { text: 'Sobald ein Thread den Browser nutzt, erscheint er hier – mit jedem Schritt live, Bildschirmfotos und einem Stopp-Knopf.' })
    )
  }
  if (pill.state === 'setup') {
    return el(
      'div',
      { class: 'empty' },
      img,
      el('h2', { text: 'Verbindung einrichten' }),
      el('p', { text: 'Die Erweiterung braucht einmalig die Verbindung zu Alraune:' }),
      el(
        'ol',
        {},
        el('li', { text: 'Alraune öffnen' }),
        el('li', { text: 'Einstellungen → Browser für Tests → Chrome-Erweiterung' }),
        el('li', { text: '„Verbindung einrichten“ klicken, dann Chrome neu starten' })
      )
    )
  }
  return el(
    'div',
    { class: 'empty' },
    img,
    el('h2', { text: 'Alraune ist nicht geöffnet' }),
    el('p', { text: 'Starte Alraune – die Erweiterung verbindet sich dann von selbst.' })
  )
}

function render() {
  const pill = statusPill(current)
  const p = document.getElementById('pill')
  p.dataset.state = pill.state
  document.getElementById('pill-text').textContent = pill.text
  const sessions = orderSessions(current.sessions || [], windowId)
  if (!sessions.length) {
    cards.clear()
    list = null
    placeholder = emptyView()
    main.replaceChildren(placeholder)
    return
  }
  if (!list) {
    list = el('div', { class: 'list' })
    main.replaceChildren(list)
  }
  const seen = new Set()
  sessions.forEach((s, i) => {
    seen.add(s.key)
    let c = cards.get(s.key)
    if (!c) {
      c = makeCard(s.key)
      cards.set(s.key, c)
    }
    updateCard(c, s)
    if (list.children[i] !== c.root) list.insertBefore(c.root, list.children[i] || null)
  })
  for (const [k, c] of cards)
    if (!seen.has(k)) {
      c.root.remove()
      cards.delete(k)
    }
  focusFromHash()
}

/** Aus dem Popup geöffnet (sidepanel.html#<Schlüssel>): diese Karte einmal hervorheben und hinscrollen. */
let focusedHash = ''
function focusFromHash() {
  const key = decodeURIComponent(location.hash.slice(1))
  if (!key || location.hash === focusedHash) return
  const c = cards.get(key)
  if (!c) return
  focusedHash = location.hash
  for (const other of cards.values()) delete other.root.dataset.focus
  c.root.dataset.focus = 'true'
  c.root.scrollIntoView({ block: 'start', behavior: 'smooth' })
  setTimeout(() => delete c.root.dataset.focus, 2400)
}
window.addEventListener('hashchange', focusFromHash)

// Zeitangaben („vor 12 s“) laufen weiter
setInterval(() => {
  for (const t of document.querySelectorAll('.steps time')) t.textContent = relTime(t.getAttribute('datetime'))
}, 5000)
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render)
