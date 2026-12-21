// Popup am Symbol: Verbindungsstatus, wer gerade im Browser arbeitet (Klick öffnet die Seitenleiste bei diesem Thread,
// Stopp direkt in der Zeile), Leerzustand, Hilfe bei fehlender Verbindung, Knopf zur Seitenleiste.
import { connectUi, el, logo, syncToolbarIcon } from './client.js'
import { HARNESS_ICONS } from './harness-icons.js'
import { compact, initials, popupModel, rowSubtitle } from './lib.js'

const main = document.getElementById('main')
const pill = document.getElementById('pill')
const pillText = document.getElementById('pill-text')
const versions = document.getElementById('versions')
document.getElementById('logo').replaceWith(logo())
syncToolbarIcon()
let windowId = null
chrome.windows.getCurrent().then((w) => (windowId = w.id))

/** Fester SVG-Text aus dieser Datei (nie Daten von außen) → Element */
function svg(markup) {
  const t = document.createElement('template')
  t.innerHTML = markup
  return t.content.firstElementChild
}

const ICON_PANEL =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25"/><path d="M10 2.75v10.5"/><path d="M11.75 5.5h.5M11.75 7.5h.5" stroke-linecap="round"/></svg>'
const ICON_STOP = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2" fill="currentColor"/></svg>'
const ICON_OPEN =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V4.5A.5.5 0 0 1 3 4h3.5"/></svg>'

/** Kleine Bilder für Leer-, Getrennt- und Einrichten-Zustand (Akzentfläche, Linien in Textfarbe) */
const ART = {
  idle: `<svg class="p-art" viewBox="0 0 84 84" fill="none" aria-hidden="true">
    <circle cx="42" cy="42" r="40" style="fill:var(--accent-soft)"/>
    <rect x="18" y="24" width="48" height="34" rx="6" style="fill:var(--bg);stroke:var(--line3)" stroke-width="1.5"/>
    <path d="M18 32h48" style="stroke:var(--line3)" stroke-width="1.5"/>
    <circle cx="23.5" cy="28" r="1.3" style="fill:var(--faint)"/><circle cx="28" cy="28" r="1.3" style="fill:var(--faint)"/>
    <rect x="25" y="39" width="22" height="3" rx="1.5" style="fill:var(--line)"/><rect x="25" y="46" width="15" height="3" rx="1.5" style="fill:var(--line)"/>
    <path d="M50 44.5 63 51l-6 1.6-2.6 6Z" style="fill:var(--accent);stroke:var(--bg)" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M64 22.5v4M62 24.5h4" style="stroke:var(--accent)" stroke-width="1.5" stroke-linecap="round" opacity=".6"/>
  </svg>`,
  off: `<svg class="p-art" viewBox="0 0 84 84" fill="none" aria-hidden="true">
    <circle cx="42" cy="42" r="40" style="fill:var(--raised)"/>
    <path d="M21 48h10a5 5 0 0 0 5-5v-4a5 5 0 0 0-5-5H21" style="stroke:var(--faint)" stroke-width="2" stroke-linecap="round"/>
    <path d="M36 37.5h5M36 44.5h5" style="stroke:var(--faint)" stroke-width="2" stroke-linecap="round"/>
    <path d="M63 34H53a5 5 0 0 0-5 5v4a5 5 0 0 0 5 5h10" style="stroke:var(--accent)" stroke-width="2" stroke-linecap="round"/>
    <path d="M44.5 30.5 41 27M44.5 52l-3.5 3.5" style="stroke:var(--line3)" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`,
  setup: `<svg class="p-art" viewBox="0 0 84 84" fill="none" aria-hidden="true">
    <circle cx="42" cy="42" r="40" style="fill:var(--accent-soft)"/>
    <rect x="17" y="33" width="26" height="18" rx="9" style="stroke:var(--accent)" stroke-width="2.4" transform="rotate(-35 30 42)"/>
    <rect x="41" y="33" width="26" height="18" rx="9" style="stroke:var(--ink)" stroke-width="2.4" opacity=".75" transform="rotate(-35 54 42)"/>
    <path d="M62 20.5v4M60 22.5h4" style="stroke:var(--accent)" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`
}

const api = connectUi(render)

document.getElementById('open-app').addEventListener('click', openApp)

/** alraune://open holt die App nach vorn (Chrome fragt beim ersten Mal, ob es Alraune öffnen darf). */
function openApp() {
  chrome.tabs.create({ url: 'alraune://open' }).then(
    () => window.close(),
    () => {}
  )
}

/** Seitenleiste öffnen, optional bei einem Thread (Schlüssel im Fragment, die Seitenleiste springt dorthin). */
function openPanel(key) {
  // beides direkt im Klick: über einen await ginge die Nutzergeste verloren
  void chrome.sidePanel.setOptions({ path: key ? `sidepanel.html#${encodeURIComponent(key)}` : 'sidepanel.html' }).catch(() => {})
  chrome.sidePanel.open({ windowId }).then(
    () => window.close(),
    () => {}
  )
}

function harnessTile(name) {
  const icon = HARNESS_ICONS[name]
  const tile = el('span', { class: 'p-tile', title: name || 'Agent' })
  if (!icon) {
    tile.textContent = initials(name)
    return tile
  }
  const fill = icon.mono ? 'currentColor' : 'none'
  const rule = icon.evenodd ? ' fill-rule="evenodd"' : ''
  tile.append(svg(`<svg viewBox="0 0 24 24" fill="${fill}"${rule} aria-hidden="true">${icon.inner}</svg>`))
  return tile
}

/** Zeile je Thread, nach Schlüssel wiederverwendet (Fokus und gedrückter Stopp bleiben bei jedem Schritt erhalten). */
const rows = new Map()

function makeRow(key) {
  const r = {}
  r.tile = el('span')
  r.title = el('span', { class: 'p-title' })
  r.liveDot = el('span', { class: 'p-dot live' })
  r.subtitle = el('span')
  r.open = el(
    'button',
    { class: 'p-open', type: 'button', title: 'In der Seitenleiste zeigen', onclick: () => openPanel(key) },
    r.tile,
    el('span', { class: 'p-text' }, r.title, el('span', { class: 'p-step' }, r.liveDot, r.subtitle))
  )
  r.stop = el('button', {
    class: 'p-stop',
    type: 'button',
    title: 'Stoppen',
    onclick: async () => {
      r.stop.disabled = true
      const res = await api.request({ type: 'stop', key })
      if (!res.ok) {
        r.stop.disabled = false
        r.stop.title = res.error || 'Stoppen ging nicht'
      }
    }
  })
  r.stop.append(svg(ICON_STOP))
  r.root = el('div', { class: 'p-row' }, r.open, r.stop)
  r.harness = undefined
  return r
}

function updateRow(r, s) {
  r.root.dataset.running = String(!!s.running)
  r.title.textContent = s.threadTitle || 'Ohne Titel'
  r.subtitle.textContent = rowSubtitle(s)
  r.liveDot.hidden = !s.running
  r.stop.hidden = !s.running
  if (!s.running) r.stop.disabled = false
  r.stop.setAttribute('aria-label', `„${s.threadTitle || 'Agent'}“ stoppen`)
  if (r.harness !== s.harness) {
    r.harness = s.harness
    const t = harnessTile(s.harness)
    r.tile.replaceWith(t)
    r.tile = t
  }
}

/** Liste auf die Sitzungen bringen, ohne vorhandene Zeilen neu zu bauen */
function syncList(list, sessions, seen) {
  sessions.forEach((s, i) => {
    seen.add(s.key)
    let r = rows.get(s.key)
    if (!r) rows.set(s.key, (r = makeRow(s.key)))
    updateRow(r, s)
    if (list.children[i] !== r.root) list.insertBefore(r.root, list.children[i] || null)
  })
  while (list.children.length > sessions.length) list.lastElementChild.remove()
}

function empty(art, title, text, extra = null) {
  return el('div', { class: 'p-empty' }, svg(ART[art]), el('h2', { text: title }), el('p', { text }), extra)
}

function primaryButton() {
  const b = el('button', { class: 'p-primary', type: 'button', onclick: () => openPanel(null) })
  b.append(svg(ICON_PANEL), 'Seitenleiste öffnen')
  return b
}

/** Gerüst je Zustand; nur bei einem Wechsel des Zustands neu gebaut */
let frame = null

function buildFrame(kind) {
  const f = { kind }
  if (kind === 'connecting') {
    const sk = () => el('div', { class: 'p-skeleton' }, el('i', { style: 'width:30px;height:30px;border-radius:8px' }), el('div', { style: 'flex:1;display:grid;gap:6px' }, el('i', { style: 'height:10px;width:70%' }), el('i', { style: 'height:8px;width:45%' })))
    f.nodes = [sk(), sk(), el('div', { class: 'p-actions' }, primaryButton())]
  } else if (kind === 'setup') {
    f.nodes = [
      empty(
        'setup',
        'Noch nicht verbunden',
        'Die Erweiterung braucht einmal eine Verbindung zur Alraune-App.',
        el(
          'ol',
          { class: 'p-steps' },
          el('li', { text: 'In Alraune: Einstellungen → Browser für Tests → Chrome-Erweiterung' }),
          el('li', { text: '„Verbindung einrichten“ klicken' }),
          el('li', { text: 'Chrome einmal neu starten' })
        )
      )
    ]
  } else if (kind === 'off') {
    const open = el('button', { class: 'p-secondary', type: 'button', onclick: openApp })
    open.append(svg(ICON_OPEN), 'Alraune öffnen')
    f.nodes = [empty('off', 'Alraune ist nicht geöffnet', 'Sobald die App läuft, verbindet sich die Erweiterung von selbst.'), el('div', { class: 'p-actions' }, open)]
  } else {
    f.count = el('span')
    f.runningList = el('div', { class: 'p-list' })
    f.recentList = el('div', { class: 'p-list' })
    f.recentHead = el('div', { class: 'p-section' }, el('span', { text: 'Zuletzt' }))
    f.nodes =
      kind === 'working'
        ? [el('div', { class: 'p-section' }, el('span', { text: 'Arbeitet gerade' }), f.count), f.runningList, f.recentHead, f.recentList, el('div', { class: 'p-actions' }, primaryButton())]
        : [empty('idle', 'Alles ruhig', 'Gerade arbeitet kein Agent im Browser. Startet ein Thread den Browser, siehst du ihn hier.'), f.recentHead, f.recentList, el('div', { class: 'p-actions' }, primaryButton())]
  }
  return f
}

function render(state) {
  const m = popupModel(state)
  pill.dataset.state = m.pill.state
  pillText.textContent = m.pill.text
  versions.textContent = `Erweiterung ${chrome.runtime.getManifest().version}${state.appVersion ? ` · App ${state.appVersion}` : ''}`
  // Im getrennten Zustand ist „Alraune öffnen“ schon der Hauptknopf
  document.getElementById('open-app').hidden = m.kind === 'off'
  if (frame?.kind !== m.kind) {
    frame = buildFrame(m.kind)
    rows.clear()
    main.replaceChildren(...compact(...frame.nodes))
  }
  if (frame.runningList) {
    const seen = new Set()
    if (frame.count) frame.count.textContent = String(m.running.length)
    syncList(frame.runningList, m.running, seen)
    syncList(frame.recentList, m.recent, seen)
    frame.recentHead.hidden = !m.recent.length
    for (const k of rows.keys()) if (!seen.has(k)) rows.delete(k)
  }
}
