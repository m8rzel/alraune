// Web-Ansicht eines Links: holt die verschlossene Momentaufnahme und entschlüsselt sie hier im Browser.
// Der Schlüssel steht nur im Fragment (#…) und verlässt den Browser nie. Inhalte werden ausschließlich per
// textContent/createElement eingesetzt – nie als HTML (Markdown: markdown.js). Einzige Ausnahme: Board-HTML aus Designs,
// und Seiten, und das nur in <iframe sandbox="" srcdoc> bzw. – mit „Skripte ausführen“ – im Rahmen mit nur allow-scripts
// und eigener CSP (board-frame.js). Gebündelt von build.mjs nach web/dist/link.js.
import { LinkPasswordError, isPasswordLink, openLink } from '../../packages/protocol/src/share.ts'
import { appLink } from './app-link.js'
import { boardFrame, scriptFrame } from './board-frame.js'
import { localeTag, localizeDocument, t, tn } from './i18n.js'
import { parseMarkdown, toDom } from './markdown.js'

const PRODUCT = 'Alraune'
const app = document.getElementById('app')
localizeDocument()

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
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(localeTag(), { dateStyle: 'medium', timeStyle: 'short' })
}

function day(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })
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
    el('h2', '', t('Import into {product}', { product: PRODUCT })),
    el(
      'p',
      'meta',
      t('You can import {what} into {product} as your own project – independent of the original, no account needed. ', {
        what: t(snap.scope === 'doc' || snap.scope === 'artifact' ? 'this doc' : snap.scope === 'design' ? 'this design' : snap.copy ? 'this copy' : 'this snapshot'),
        product: PRODUCT,
      }) +
        t('“Open in {product}” fills in the address there; nothing is imported until you confirm. ', { product: PRODUCT }) +
        (withPassword
          ? t('Without the app installed: copy the address and paste it in {product} under “Shared with me” → “Import from link” (you will be asked for the password there).', { product: PRODUCT })
          : t('Without the app installed: copy the address and paste it in {product} under “Shared with me” → “Import from link”.', { product: PRODUCT })),
    ),
  )
  const open = el('a', 'button', t('Open in {product}', { product: PRODUCT }))
  open.href = appLink(location)
  open.rel = 'noreferrer'
  const button = el('button', 'secondary', t('Copy address'))
  button.type = 'button'
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      button.textContent = t('Copied')
    } catch {
      button.textContent = t('Can’t copy – copy the address from the address bar')
    }
    setTimeout(() => (button.textContent = t('Copy address')), 2500)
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
  if (at && !single) section.append(el('p', 'meta', t('As of {date}', { date: at })))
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
  const facts = [
    tn(boards.length, '{count} board', '{count} boards'),
    d.scripts ? t('Interactive as in the app') : t('Preview without scripts – interactive parts don’t run here'),
  ]
  if (d.imagesOmitted) facts.push(tn(d.imagesOmitted, '{count} image shown only as a placeholder', '{count} images shown only as placeholders'))
  if (d.filesOmitted) facts.push(tn(d.filesOmitted, '{count} file was too large for the link', '{count} files were too large for the link'))
  section.append(el('p', 'meta', facts.join(' · ')))
  if (!boards.length) {
    section.append(el('p', 'status', t('This design contains no boards.')))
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
    for (const x of tiles.children) x.setAttribute('aria-pressed', 'false')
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
      for (const x of tiles.children) x.setAttribute('aria-pressed', x === tile ? 'true' : 'false')
      showBoard(viewer, b, close, !!d.scripts, d.files)
    })
    tiles.append(tile)
  })
  section.append(tiles, viewer)
  return section
}

function showBoard(viewer, b, close, scripts, files) {
  const head = el('div', 'board-head')
  head.append(el('strong', '', b.name || b.id))
  const x = el('button', 'secondary', t('Close'))
  x.type = 'button'
  x.addEventListener('click', close)
  head.append(x)
  const stage = el('div', 'board-stage')
  const frame = scripts ? scriptFrame(document, b.html, b.name || b.id, { files, path: b.path }) : boardFrame(document, b.html, b.name || b.id)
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
  const link = el('a', 'button secondary', t('Download'))
  // neutraler Typ: der Blob wird nur heruntergeladen, nie hier als Seite oder Bild geöffnet
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  link.download = a.fileName || a.title || t('File')
  link.rel = 'noreferrer'
  return link
}

/** Hinweiszeile über der Seite: woher der Stand kommt */
function sourceNote(a) {
  if (a.scripts) return t('Interactive as in the app – scripts run isolated, without access to this page.')
  if (a.source === 'rendered') {
    const at = a.renderedAt ? new Date(a.renderedAt) : null
    const time = at && !Number.isNaN(at.getTime()) ? at.toLocaleString(localeTag(), { dateStyle: 'medium', timeStyle: 'short' }) : ''
    return t('As of {time} – the way the page looked in {product}. Interactive parts don’t run here.', { time: time || t('unknown'), product: PRODUCT })
  }
  if (a.source === 'source') return t('This page needs scripts or live data. Shown here is its structure without scripts – content that only appears while it runs is missing.')
  return t('Preview without scripts – interactive parts don’t run here.')
}

/**
 * Einzelnes Artefakt: Seite (<iframe sandbox> ohne Skripte; mit a.scripts im Rahmen mit allow-scripts), Markdown, Text, Bild (data:), PDF (blob:-Rahmen plus
 * Herunterladen – manche Browser zeigen PDFs nicht eingebettet).
 */
function artifactSection(a) {
  const section = el('section', 'artifact')
  if (a.type === 'html') {
    const facts = [sourceNote(a)]
    if (a.imagesOmitted) facts.push(tn(a.imagesOmitted, '{count} image shown only as a placeholder', '{count} images shown only as placeholders'))
    if (a.filesOmitted) facts.push(tn(a.filesOmitted, '{count} file was too large for the link', '{count} files were too large for the link'))
    section.append(el('p', 'meta', facts.join(' · ')))
    const stage = el('div', 'page-stage')
    const frame = a.scripts ? scriptFrame(document, a.html, a.title || t('Page'), { files: a.files, path: a.path }) : boardFrame(document, a.html, a.title || t('Page'))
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
    section.append(el('p', 'status error', t('The file is too large to show here.')))
    return section
  }
  if (a.type === 'image') {
    const img = el('img', 'artifact-image')
    img.alt = a.title || t('Image')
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
      section.append(el('p', 'status error', t('The file is not a valid PDF.')))
      return section
    }
    section.append(el('p', 'meta', t('If your browser doesn’t show the PDF here, download it.')))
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
  section.append(el('p', 'status', t('The web view can’t show this kind of content.')))
  return section
}

// English source texts; translated with t() where they are shown
const KICKER = { doc: 'Shared doc', design: 'Shared design' }
const ARTIFACT_KICKER = { html: 'Shared page', markdown: 'Shared document', pdf: 'Shared PDF', image: 'Shared image', text: 'Shared file' }
/** Bekannte Arten; ein neuerer Link mit unbekannter Art bekommt einen klaren Hinweis statt einer leeren Seite */
const KNOWN_SCOPES = ['project', 'thread', 'doc', 'design', 'artifact']

function render(snap, expiresAt, withPassword) {
  document.title = `${snap.title || t('Untitled')} – ${PRODUCT}`
  if (snap.scope !== undefined && !KNOWN_SCOPES.includes(snap.scope))
    return showNotice(t('Newer kind of link'), t('This link contains content this view doesn’t know yet. Please update the server or open the link in the app.'))
  if (snap.scope === 'artifact') return renderArtifact(snap, expiresAt, withPassword)
  const count = snap.threads.length
  const docs = Array.isArray(snap.docs) ? snap.docs : []
  const designs = Array.isArray(snap.designs) ? snap.designs : []
  const single = snap.scope === 'doc' || snap.scope === 'design'
  const facts = [t('As of {date}', { date: when(snap.createdAt) })]
  if (count > 1) facts.push(tn(count, '{count} conversation', '{count} conversations'))
  if (!single && docs.length) facts.push(tn(docs.length, '{count} doc', '{count} docs'))
  if (!single && designs.length) facts.push(tn(designs.length, '{count} design', '{count} designs'))
  if (expiresAt) facts.push(t('Link expires on {date}', { date: day(expiresAt) }))
  const head = el('header', 'page-head')
  head.append(
    el('p', 'kicker', t(KICKER[snap.scope] ?? (snap.copy ? 'Shared copy' : 'Shared snapshot'))),
    el('h1', '', snap.title || t('Untitled')),
    el('p', 'meta', facts.join(' · ')),
  )
  const parts = [head]
  if (count === 0 && !docs.length && !designs.length) parts.push(el('p', 'status', t('This snapshot contains no conversations.')))
  for (const th of snap.threads) {
    const section = el('section', 'thread')
    if (count > 1 || (th.title && th.title !== snap.title)) section.append(el('h2', '', th.title || t('Conversation')))
    if (th.messages.length === 0) section.append(el('p', 'status', t('No messages yet.')))
    for (const m of th.messages) {
      const box = el('article', m.role === 'user' ? 'message user' : 'message')
      const at = when(m.at)
      const who = el('div', 'who')
      who.append(el('span', 'role', m.role === 'user' ? t('Question') : t('Answer')))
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
  if (a.source !== 'rendered') facts.push(t('As of {date}', { date: when(snap.createdAt) }))
  if (expiresAt) facts.push(t('Link expires on {date}', { date: day(expiresAt) }))
  const head = el('header', 'page-head')
  head.append(el('p', 'kicker', t(ARTIFACT_KICKER[a.type] ?? 'Shared content')), el('h1', '', snap.title || t('Untitled')))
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
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return showNotice(t('Invalid address'), t('This address is not a valid link.'))
  if (!/^[A-Za-z0-9_-]{43}$/.test(key))
    return showNotice(t('Incomplete address'), t('The key is missing from the address (the part after “#”). Please open the complete link.'))
  let res
  try {
    res = await fetch(`/v1/links/${encodeURIComponent(id)}/body`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' })
  } catch {
    return showStatus(t('The server is not reachable.'), true)
  }
  if (res.status === 410)
    return showNotice(t('Link expired'), t('This link has expired and can no longer be opened. Ask the person who shared it for a new one.'))
  if (res.status === 404) return showNotice(t('Link not found'), t('This link was deleted or never existed.'))
  if (res.status === 429) return showStatus(t('Too many requests – please wait a moment and reload.'), true)
  if (!res.ok) return showStatus(t('The link could not be loaded.'), true)
  let body
  let expiresAt = null
  try {
    const j = await res.json()
    body = j.body
    expiresAt = typeof j.expiresAt === 'string' ? j.expiresAt : null
  } catch {
    return showStatus(t('The link could not be loaded.'), true)
  }
  if (isPasswordLink(body)) return askPassword(key, id, body, expiresAt)
  try {
    render(await openLink(key, id, body), expiresAt, false)
  } catch {
    showStatus(t('Decryption failed – is the link complete and unchanged?'), true)
  }
}

/** Passwort-Link: Passwort abfragen; die Ableitung (Argon2id) und das Entschlüsseln laufen nur hier im Browser */
function askPassword(key, id, body, expiresAt, hint) {
  const form = el('form', 'unlock')
  const label = el('label', '', t('Password'))
  const input = el('input')
  input.type = 'password'
  input.id = 'link-password'
  input.name = 'password'
  input.autocomplete = 'current-password'
  input.required = true
  label.htmlFor = input.id
  const button = el('button', '', t('Open'))
  button.type = 'submit'
  const box = el('div', 'notice')
  box.append(el('h1', '', t('Protected link')), el('p', 'meta', t('This link is additionally protected with a password. You get the password separately from the address.')))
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
    button.textContent = t('Decrypting …')
    try {
      render(await openLink(key, id, body, input.value), expiresAt, true)
    } catch (err) {
      if (err instanceof LinkPasswordError) return askPassword(key, id, body, expiresAt, t('The password is incorrect.'))
      showStatus(t('Decryption failed – is the link complete and unchanged?'), true)
    }
  })
}

main()
// anderer Schlüssel in derselben Adresse (nur das Fragment geändert) → neu entschlüsseln
window.addEventListener('hashchange', () => {
  showStatus(t('Decrypting …'))
  main()
})
