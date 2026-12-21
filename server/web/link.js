// Web-Ansicht eines Links: holt die verschlossene Momentaufnahme und entschlüsselt sie hier im Browser.
// Der Schlüssel steht nur im Fragment (#…) und verlässt den Browser nie. Inhalte werden ausschließlich per
// textContent/createElement eingesetzt – nie als HTML (Markdown: markdown.js). Einzige Ausnahme: Board-HTML aus Designs,
// und Seiten, und das nur in <iframe sandbox="" srcdoc> bzw. – mit „Skripte ausführen“ – im Rahmen mit nur allow-scripts
// und eigener CSP ohne Netz (board-frame.js). Gebündelt von build.mjs nach web/dist/link.js.
import { LinkPasswordError, isPasswordLink, openLink } from '../../packages/protocol/src/share.ts'
import { appLink } from './app-link.js'
import { boardFrame, scriptFrame } from './board-frame.js'
import { parseMarkdown, toDom } from './markdown.js'

const PRODUCT = 'Alraune'
const app = document.getElementById('app')

function el(tag, className, text) {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

function showStatus(text, error = false) {
  app.replaceChildren(el('p', error ? 'status error' : 'status', text))
}

/** Hinweis-Seite (abgelaufen, gelöscht, unvollständige Adresse …) mit Titel und Erklärung */
function showNotice(title, text) {
  const box = el('div', 'notice')
  box.append(el('h1', '', title), el('p', 'meta', text))
  app.replaceChildren(box)
}

function when(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
}

function day(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })
}

/** Text einer Nachricht als Markdown; fällt bei Fehlern auf reinen Text zurück */
/** Länger als das zeigt die Seite als reinen Text: der Leser ist nicht linear, ein präparierter Text fröre den Tab ein */
const MARKDOWN_MAX = 100_000

function markdown(text) {
  const box = el('div', 'text')
  if (text.length > MARKDOWN_MAX) {
    box.classList.add('plain')
    box.textContent = text
    return box
  }
  try {
    box.append(toDom(document, parseMarkdown(text)))
  } catch {
    box.classList.add('plain')
    box.textContent = text
  }
  return box
}

/** „In Alraune übernehmen“: unabhängige Kopie in der eigenen App (direkt öffnen oder Adresse kopieren und dort einfügen) */
function importBox(snap, withPassword) {
  const box = el('section', 'import')
  box.append(
    el('h2', '', `In ${PRODUCT} übernehmen`),
    el(
      'p',
      'meta',
      `Du kannst ${snap.scope === 'doc' || snap.scope === 'artifact' ? 'dieses Doc' : snap.scope === 'design' ? 'dieses Design' : snap.copy ? 'diese Kopie' : 'diese Momentaufnahme'} als eigenes Projekt in ${PRODUCT} übernehmen – unabhängig vom Original, ohne Konto. ` +
        `„In ${PRODUCT} öffnen“ füllt die Adresse dort vor, übernommen wird erst nach deiner Bestätigung. ` +
        `Ohne installierte App: Adresse kopieren und in ${PRODUCT} unter „Mit mir geteilt“ → „Aus Link übernehmen“ einfügen${withPassword ? ' (dort wird auch das Passwort abgefragt)' : ''}.`,
    ),
  )
  const open = el('a', 'button', `In ${PRODUCT} öffnen`)
  open.href = appLink(location)
  open.rel = 'noreferrer'
  const button = el('button', 'secondary', 'Adresse kopieren')
  button.type = 'button'
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      button.textContent = 'Kopiert'
    } catch {
      button.textContent = 'Kopieren nicht möglich – Adresse aus der Adresszeile kopieren'
    }
    setTimeout(() => (button.textContent = 'Adresse kopieren'), 2500)
  })
  const actions = el('div', 'actions')
  actions.append(open, button)
  box.append(actions)
  return box
}

/** Doc: Titel (außer es ist der Seitentitel), Stand, Markdown */
function docSection(d, single) {
  const section = el('section', 'doc')
  if (!single) section.append(el('h2', '', d.title || 'Doc'))
  const at = day(d.updatedAt)
  if (at && !single) section.append(el('p', 'meta', `Stand vom ${at}`))
  const body = markdown(d.markdown)
  body.classList.add('doc-body')
  section.append(body)
  return section
}

/** Whiteboard als ein Board (fertige, skriptfreie Seite aus der App) */
const WHITEBOARD = { id: 'whiteboard', name: 'Whiteboard', group: null, width: 1440, height: 900 }

/**
 * Design: Kacheln mit den Board-Namen, Klick öffnet das Board darunter – nur in <iframe sandbox> (board-frame.js),
 * auf die verfügbare Breite verkleinert.
 */
function designSection(d, single) {
  const section = el('section', 'design')
  if (!single) section.append(el('h2', '', d.title || 'Design'))
  const boards = d.mode === 'whiteboard' && typeof d.whiteboard === 'string' ? [{ ...WHITEBOARD, html: d.whiteboard }] : d.boards
  const facts = [boards.length === 1 ? '1 Board' : `${boards.length} Boards`, d.scripts ? 'Interaktiv wie in der App – ohne Netz' : 'Vorschau ohne Skripte – interaktive Teile laufen hier nicht']
  if (d.imagesOmitted) facts.push(d.imagesOmitted === 1 ? '1 Bild nur als Platzhalter' : `${d.imagesOmitted} Bilder nur als Platzhalter`)
  section.append(el('p', 'meta', facts.join(' · ')))
  if (!boards.length) {
    section.append(el('p', 'status', 'Dieses Design enthält keine Boards.'))
    return section
  }
  const tiles = el('div', 'tiles')
  const viewer = el('div', 'board-view')
  viewer.hidden = true
  let open = null
  const close = () => {
    open = null
    viewer.hidden = true
    viewer.replaceChildren()
    for (const t of tiles.children) t.setAttribute('aria-pressed', 'false')
  }
  boards.forEach((b, i) => {
    const tile = el('button', 'tile')
    tile.type = 'button'
    tile.setAttribute('aria-pressed', 'false')
    tile.append(el('span', 'tile-name', b.name || b.id))
    tile.append(el('span', 'tile-meta', [b.group, `${Math.round(b.width)} × ${Math.round(b.height)}`].filter(Boolean).join(' · ')))
    tile.addEventListener('click', () => {
      if (open === i) return close()
      open = i
      for (const t of tiles.children) t.setAttribute('aria-pressed', t === tile ? 'true' : 'false')
      showBoard(viewer, b, close, !!d.scripts)
    })
    tiles.append(tile)
  })
  section.append(tiles, viewer)
  return section
}

function showBoard(viewer, b, close, scripts) {
  const head = el('div', 'board-head')
  head.append(el('strong', '', b.name || b.id))
  const x = el('button', 'secondary', 'Schließen')
  x.type = 'button'
  x.addEventListener('click', close)
  head.append(x)
  const stage = el('div', 'board-stage')
  const frame = (scripts ? scriptFrame : boardFrame)(document, b.html, b.name || b.id)
  const w = Math.max(1, b.width)
  const h = Math.max(1, b.height)
  // Maße über CSSOM (erlaubt unter der CSP, anders als style-Attribute im HTML)
  frame.style.width = `${w}px`
  frame.style.height = `${h}px`
  const fit = () => {
    const scale = Math.min(1, (stage.clientWidth || w) / w)
    frame.style.transform = `scale(${scale})`
    stage.style.height = `${Math.ceil(h * scale)}px`
  }
  stage.append(frame)
  viewer.replaceChildren(head, stage)
  viewer.hidden = false
  fit()
  if (typeof ResizeObserver === 'function') new ResizeObserver(fit).observe(stage)
  viewer.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

/** Größte Datei, die als data:/blob:-Adresse gezeigt wird (Schutz vor präparierten Riesen-Links; die App bleibt weit darunter) */
const ARTIFACT_DATA_MAX = 8_000_000

/** base64 → Bytes (ohne atob-Grenzen bei großen Dateien) */
function bytesOf(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function downloadButton(a, bytes) {
  const link = el('a', 'button secondary', 'Herunterladen')
  // neutraler Typ: der Blob wird nur heruntergeladen, nie hier als Seite oder Bild geöffnet
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  link.download = a.fileName || a.title || 'Datei'
  link.rel = 'noreferrer'
  return link
}

/** Hinweiszeile über der Seite: woher der Stand kommt */
function sourceNote(a) {
  if (a.scripts) return 'Interaktiv wie in der App – Skripte laufen abgeschottet, ohne Netz und ohne Zugriff auf diese Seite.'
  if (a.source === 'rendered') {
    const t = a.renderedAt ? new Date(a.renderedAt) : null
    const time = t && !Number.isNaN(t.getTime()) ? t.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : ''
    return `Stand von ${time || 'unbekannt'} – so, wie die Seite in ${PRODUCT} aussah. Interaktive Teile laufen hier nicht.`
  }
  if (a.source === 'source') return 'Diese Seite braucht Skripte oder Live-Daten. Hier steht ihr Aufbau ohne Skripte – Inhalte, die erst beim Laufen entstehen, fehlen.'
  return 'Vorschau ohne Skripte – interaktive Teile laufen hier nicht.'
}

/**
 * Einzelnes Artefakt: Seite (<iframe sandbox> ohne Skripte; mit a.scripts im Rahmen mit allow-scripts ohne Netz), Markdown, Text, Bild (data:), PDF (blob:-Rahmen plus
 * Herunterladen – manche Browser zeigen PDFs nicht eingebettet).
 */
function artifactSection(a) {
  const section = el('section', 'artifact')
  if (a.type === 'html') {
    const facts = [sourceNote(a)]
    if (a.imagesOmitted) facts.push(a.imagesOmitted === 1 ? '1 Bild nur als Platzhalter' : `${a.imagesOmitted} Bilder nur als Platzhalter`)
    section.append(el('p', 'meta', facts.join(' · ')))
    const stage = el('div', 'page-stage')
    const frame = (a.scripts ? scriptFrame : boardFrame)(document, a.html, a.title || 'Seite')
    frame.className = 'page-frame'
    stage.append(frame)
    section.append(stage)
    return section
  }
  if (a.type === 'markdown') {
    const body = markdown(a.text)
    body.classList.add('doc-body')
    section.append(body)
    return section
  }
  if (a.type === 'text') {
    section.append(el('pre', 'text-file', a.text))
    return section
  }
  if ((a.type === 'image' || a.type === 'pdf') && a.data.length > (ARTIFACT_DATA_MAX * 4) / 3) {
    section.append(el('p', 'status error', 'Die Datei ist zu groß, um sie hier zu zeigen.'))
    return section
  }
  if (a.type === 'image') {
    const img = el('img', 'artifact-image')
    img.alt = a.title || 'Bild'
    img.src = `data:${a.mime};base64,${a.data}`
    section.append(img)
    const actions = el('div', 'actions')
    actions.append(downloadButton(a, bytesOf(a.data)))
    section.append(actions)
    return section
  }
  if (a.type === 'pdf') {
    const bytes = bytesOf(a.data)
    // nur echte PDFs: der Rahmen zeigt die Datei mit dem PDF-Betrachter des Browsers, nie als Seite
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') {
      section.append(el('p', 'status error', 'Die Datei ist kein gültiges PDF.'))
      return section
    }
    section.append(el('p', 'meta', 'Zeigt dein Browser das PDF hier nicht an, lade es herunter.'))
    const frame = el('iframe', 'pdf-frame')
    frame.setAttribute('title', a.title || 'PDF')
    frame.setAttribute('referrerpolicy', 'no-referrer')
    frame.src = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
    section.append(frame)
    const actions = el('div', 'actions')
    actions.append(downloadButton(a, bytes))
    section.append(actions)
    return section
  }
  section.append(el('p', 'status', 'Diese Art Inhalt kann die Web-Ansicht nicht zeigen.'))
  return section
}

const KICKER = { doc: 'Geteiltes Doc', design: 'Geteiltes Design' }
const ARTIFACT_KICKER = { html: 'Geteilte Seite', markdown: 'Geteiltes Dokument', pdf: 'Geteiltes PDF', image: 'Geteiltes Bild', text: 'Geteilte Datei' }
/** Bekannte Arten; ein neuerer Link mit unbekannter Art bekommt einen klaren Hinweis statt einer leeren Seite */
const KNOWN_SCOPES = ['project', 'thread', 'doc', 'design', 'artifact']

function render(snap, expiresAt, withPassword) {
  document.title = `${snap.title || 'Ohne Titel'} – ${PRODUCT}`
  if (snap.scope !== undefined && !KNOWN_SCOPES.includes(snap.scope))
    return showNotice('Neuere Art von Link', 'Dieser Link enthält einen Inhalt, den diese Ansicht noch nicht kennt. Bitte den Server aktualisieren oder den Link in der App öffnen.')
  if (snap.scope === 'artifact') return renderArtifact(snap, expiresAt, withPassword)
  const count = snap.threads.length
  const docs = Array.isArray(snap.docs) ? snap.docs : []
  const designs = Array.isArray(snap.designs) ? snap.designs : []
  const single = snap.scope === 'doc' || snap.scope === 'design'
  const facts = [`Stand vom ${when(snap.createdAt)}`]
  if (count > 1) facts.push(`${count} Unterhaltungen`)
  if (!single && docs.length) facts.push(docs.length === 1 ? '1 Doc' : `${docs.length} Docs`)
  if (!single && designs.length) facts.push(designs.length === 1 ? '1 Design' : `${designs.length} Designs`)
  if (expiresAt) facts.push(`Link läuft am ${day(expiresAt)} ab`)
  const head = el('header', 'page-head')
  head.append(
    el('p', 'kicker', KICKER[snap.scope] ?? (snap.copy ? 'Geteilte Kopie' : 'Geteilte Momentaufnahme')),
    el('h1', '', snap.title || 'Ohne Titel'),
    el('p', 'meta', facts.join(' · ')),
  )
  const parts = [head]
  if (count === 0 && !docs.length && !designs.length) parts.push(el('p', 'status', 'Diese Momentaufnahme enthält keine Unterhaltungen.'))
  for (const t of snap.threads) {
    const section = el('section', 'thread')
    if (count > 1 || (t.title && t.title !== snap.title)) section.append(el('h2', '', t.title || 'Unterhaltung'))
    if (t.messages.length === 0) section.append(el('p', 'status', 'Noch keine Nachrichten.'))
    for (const m of t.messages) {
      const box = el('article', m.role === 'user' ? 'message user' : 'message')
      const at = when(m.at)
      const who = el('div', 'who')
      who.append(el('span', 'role', m.role === 'user' ? 'Frage' : 'Antwort'))
      if (at) who.append(el('time', '', at))
      box.append(who, markdown(m.text))
      section.append(box)
    }
    parts.push(section)
  }
  if (docs.length && !single) parts.push(el('h2', 'part', docs.length === 1 ? 'Doc' : 'Docs'))
  for (const d of docs) parts.push(docSection(d, single))
  if (designs.length && !single) parts.push(el('h2', 'part', designs.length === 1 ? 'Design' : 'Designs'))
  for (const d of designs) parts.push(designSection(d, single))
  parts.push(importBox(snap, withPassword))
  app.replaceChildren(...parts)
}

function renderArtifact(snap, expiresAt, withPassword) {
  const a = snap.artifact
  const facts = []
  if (a.source !== 'rendered') facts.push(`Stand vom ${when(snap.createdAt)}`)
  if (expiresAt) facts.push(`Link läuft am ${day(expiresAt)} ab`)
  const head = el('header', 'page-head')
  head.append(el('p', 'kicker', ARTIFACT_KICKER[a.type] ?? 'Geteilter Inhalt'), el('h1', '', snap.title || 'Ohne Titel'))
  if (facts.length) head.append(el('p', 'meta', facts.join(' · ')))
  // Seiten und PDFs brauchen Breite; Text, Markdown und Bilder bleiben in der Lesebreite
  app.classList.toggle('wide', a.type === 'html' || a.type === 'pdf')
  const parts = [head, artifactSection(a)]
  // Übernehmen geht nur für Markdown (wird ein Doc); Seiten, PDFs und Bilder bleiben Ansicht
  if (a.type === 'markdown') parts.push(importBox(snap, withPassword))
  app.replaceChildren(...parts)
}

async function main() {
  const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '')
  const key = location.hash.slice(1)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return showNotice('Ungültige Adresse', 'Diese Adresse ist kein gültiger Link.')
  if (!/^[A-Za-z0-9_-]{43}$/.test(key))
    return showNotice('Adresse unvollständig', 'Der Schlüssel fehlt in der Adresse (der Teil hinter „#“). Bitte den vollständigen Link öffnen.')
  let res
  try {
    res = await fetch(`/v1/links/${encodeURIComponent(id)}/body`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' })
  } catch {
    return showStatus('Der Server ist nicht erreichbar.', true)
  }
  if (res.status === 410)
    return showNotice('Link abgelaufen', 'Dieser Link ist abgelaufen und lässt sich nicht mehr öffnen. Bitte die Person, die ihn geteilt hat, um einen neuen.')
  if (res.status === 404) return showNotice('Link nicht gefunden', 'Dieser Link wurde gelöscht oder hat nie existiert.')
  if (res.status === 429) return showStatus('Zu viele Abrufe – bitte kurz warten und neu laden.', true)
  if (!res.ok) return showStatus('Der Link ließ sich nicht laden.', true)
  let body
  let expiresAt = null
  try {
    const j = await res.json()
    body = j.body
    expiresAt = typeof j.expiresAt === 'string' ? j.expiresAt : null
  } catch {
    return showStatus('Der Link ließ sich nicht laden.', true)
  }
  if (isPasswordLink(body)) return askPassword(key, id, body, expiresAt)
  try {
    render(await openLink(key, id, body), expiresAt, false)
  } catch {
    showStatus('Entschlüsseln fehlgeschlagen – ist der Link vollständig und unverändert?', true)
  }
}

/** Passwort-Link: Passwort abfragen; die Ableitung (Argon2id) und das Entschlüsseln laufen nur hier im Browser */
function askPassword(key, id, body, expiresAt, hint) {
  const form = el('form', 'unlock')
  const label = el('label', '', 'Passwort')
  const input = el('input')
  input.type = 'password'
  input.id = 'link-password'
  input.name = 'password'
  input.autocomplete = 'current-password'
  input.required = true
  label.htmlFor = input.id
  const button = el('button', '', 'Öffnen')
  button.type = 'submit'
  const box = el('div', 'notice')
  box.append(el('h1', '', 'Geschützter Link'), el('p', 'meta', 'Dieser Link ist zusätzlich mit einem Passwort geschützt. Das Passwort bekommst du getrennt von der Adresse.'))
  if (hint) {
    const h = el('p', 'status error', hint)
    h.setAttribute('role', 'alert')
    box.append(h)
  }
  form.append(label, input, button)
  box.append(form)
  app.replaceChildren(box)
  input.focus()
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    button.disabled = true
    input.disabled = true
    button.textContent = 'Wird entschlüsselt …'
    try {
      render(await openLink(key, id, body, input.value), expiresAt, true)
    } catch (err) {
      if (err instanceof LinkPasswordError) return askPassword(key, id, body, expiresAt, 'Das Passwort ist falsch.')
      showStatus('Entschlüsseln fehlgeschlagen – ist der Link vollständig und unverändert?', true)
    }
  })
}

main()
// anderer Schlüssel in derselben Adresse (nur das Fragment geändert) → neu entschlüsseln
window.addEventListener('hashchange', () => {
  showStatus('Wird entschlüsselt …')
  main()
})
