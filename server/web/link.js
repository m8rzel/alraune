// Web view of a link: fetches the sealed snapshot and decrypts it here in the browser.
// The key is only in the fragment (#…) and never leaves the browser. Content is inserted exclusively via
// textContent/createElement – never as HTML (Markdown: markdown.js). Only exception: board HTML from designs,
// and pages, and only in <iframe sandbox="" srcdoc> or – with "Run scripts" – in the frame with only allow-scripts
// and its own CSP (board-frame.js). Bundled by build.mjs into web/dist/link.js.
import { LinkPasswordError, isPasswordLink, openLink } from '../../packages/protocol/src/share.ts'
import { appLink } from './app-link.js'
import { boardFrame, scriptFrame } from './board-frame.js'
import { designView, iconButton } from './design-view.js'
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

/** Notice page (expired, deleted, incomplete address …) with title and explanation */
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

/** Text of a message as Markdown; falls back to plain text on errors */
/** The page shows anything longer than this as plain text: the reader is not linear, a crafted text would freeze the tab */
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

/** "Copy to Alraune": independent copy in your own app (open directly or copy the address and paste it there) */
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

/** Doc: title (unless it is the page title), last updated, Markdown */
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

/** What a viewer should know about a design besides its content */
function designFacts(d) {
  const facts = []
  if (d.boards.length) facts.push(tn(d.boards.length, '{count} board', '{count} boards'))
  if (d.boards.length) facts.push(d.scripts ? t('Interactive as in the app') : t('Preview without scripts – interactive parts don’t run here'))
  if (d.imagesOmitted) facts.push(tn(d.imagesOmitted, '{count} image shown only as a placeholder', '{count} images shown only as placeholders'))
  if (d.filesOmitted) facts.push(tn(d.filesOmitted, '{count} file was too large for the link', '{count} files were too large for the link'))
  return facts
}

/** Frame of a board: with the link's "Run scripts" as in the app, otherwise without scripts */
const frameOf = (d) => (b, play) =>
  d.scripts ? scriptFrame(document, b.html, b.name || b.id, { files: d.files, path: b.path, play }) : boardFrame(document, b.html, b.name || b.id)

/** Design within a longer page (whole project): the same view in a box, can be enlarged to the whole window */
function designSection(d) {
  const section = el('section', 'design')
  section.append(el('h2', '', d.title || 'Design'), el('p', 'meta', designFacts(d).join(' · ')))
  const view = designView(d, frameOf(d), { embedded: true })
  if (view.kind === 'empty') {
    section.append(view.element)
    return section
  }
  const box = el('div', 'design-box')
  const bar = el('div', 'design-bar')
  const size = iconButton('expand', t('Whole window'), () => {
    const large = box.classList.toggle('large')
    size.setAttribute('aria-pressed', String(large))
  })
  size.setAttribute('aria-pressed', 'false')
  box.addEventListener('keydown', (e) => e.key === 'Escape' && box.classList.contains('large') && size.click())
  bar.append(el('span', 'grow'), ...view.tools, size)
  box.append(bar, view.element)
  section.append(box)
  return section
}

/**
 * Design or page as the only content: fills the window like in the app, with a narrow bar on top. Everything about the link
 * (state, expiry, encryption, import) is behind the info button.
 */
function showFull({ title, kicker, facts, element, tools, extra }) {
  document.body.classList.add('viewer')
  const bar = el('header', 'viewer-bar')
  const info = el('div', 'viewer-info')
  info.id = 'link-info'
  info.hidden = true
  info.append(el('p', 'kicker', kicker), ...facts.map((f) => el('p', 'meta', f)))
  if (extra) info.append(extra)
  info.append(el('p', 'meta', t('End-to-end encrypted with Alraune. The key is only in the address after “#” and is never sent to the server.')))
  const button = el('button', 'tool', t('Info'))
  button.type = 'button'
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-controls', info.id)
  const toggle = (open) => {
    info.hidden = !open
    button.setAttribute('aria-expanded', String(open))
  }
  button.addEventListener('click', () => toggle(info.hidden))
  element.addEventListener('pointerdown', () => toggle(false))
  bar.addEventListener('keydown', (e) => e.key === 'Escape' && toggle(false))
  bar.append(el('strong', 'viewer-brand', PRODUCT), el('h1', '', title), el('span', 'grow'), ...tools, button, info)
  const stage = el('div', 'viewer-stage')
  stage.append(element)
  app.replaceChildren(bar, stage)
}

function linkFacts(snap, expiresAt) {
  const facts = [t('As of {date}', { date: when(snap.createdAt) })]
  if (expiresAt) facts.push(t('Link expires on {date}', { date: day(expiresAt) }))
  return facts
}

/** Largest file shown as a data:/blob: address (protection against crafted giant links; the app stays far below) */
const ARTIFACT_DATA_MAX = 8_000_000

/** base64 → bytes (without atob limits for large files) */
function bytesOf(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function downloadButton(a, bytes) {
  const link = el('a', 'button secondary', t('Download'))
  // neutral type: the blob is only downloaded, never opened here as a page or image
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  link.download = a.fileName || a.title || t('File')
  link.rel = 'noreferrer'
  return link
}

/** Notice line above the page: where the snapshot comes from */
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

/** Page: fills the window; <iframe sandbox> without scripts, with a.scripts in the frame with allow-scripts */
function showPage(snap, a, expiresAt) {
  const facts = [sourceNote(a), ...(a.source === 'rendered' ? linkFacts(snap, expiresAt).slice(1) : linkFacts(snap, expiresAt))]
  if (a.imagesOmitted) facts.push(tn(a.imagesOmitted, '{count} image shown only as a placeholder', '{count} images shown only as placeholders'))
  if (a.filesOmitted) facts.push(tn(a.filesOmitted, '{count} file was too large for the link', '{count} files were too large for the link'))
  const title = a.title || t('Page')
  const frame = a.scripts ? scriptFrame(document, a.html, title, { files: a.files, path: a.path }) : boardFrame(document, a.html, title)
  frame.className = 'page-frame'
  showFull({ title: snap.title || t('Untitled'), kicker: t('Shared page'), facts, element: frame, tools: [] })
}

/**
 * Single artifact (pages: showPage): Markdown, text, image (data:), PDF (blob: frame plus
 * download – some browsers do not show PDFs embedded).
 */
function artifactSection(a) {
  const section = el('section', 'artifact')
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
    // only real PDFs: the frame shows the file with the browser's PDF viewer, never as a page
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
/** Known kinds; a newer link with an unknown kind gets a clear notice instead of an empty page */
const KNOWN_SCOPES = ['project', 'thread', 'doc', 'design', 'artifact']

function render(snap, expiresAt, withPassword) {
  document.title = `${snap.title || t('Untitled')} – ${PRODUCT}`
  if (snap.scope !== undefined && !KNOWN_SCOPES.includes(snap.scope))
    return showNotice(t('Newer kind of link'), t('This link contains content this view doesn’t know yet. Please update the server or open the link in the app.'))
  if (snap.scope === 'artifact') return renderArtifact(snap, expiresAt, withPassword)
  document.body.classList.remove('viewer')
  if (snap.scope === 'design' && snap.designs?.length === 1) {
    const d = snap.designs[0]
    const view = designView(d, frameOf(d))
    return showFull({
      title: snap.title || t('Untitled'),
      kicker: t('Shared design'),
      facts: [...designFacts(d), ...linkFacts(snap, expiresAt)],
      element: view.element,
      tools: view.tools,
      extra: importBox(snap, withPassword),
    })
  }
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
  for (const d of designs) parts.push(designSection(d))
  parts.push(importBox(snap, withPassword))
  app.replaceChildren(...parts)
}

function renderArtifact(snap, expiresAt, withPassword) {
  const a = snap.artifact
  if (a.type === 'html') return showPage(snap, a, expiresAt)
  document.body.classList.remove('viewer')
  const facts = []
  facts.push(t('As of {date}', { date: when(snap.createdAt) }))
  if (expiresAt) facts.push(t('Link expires on {date}', { date: day(expiresAt) }))
  const head = el('header', 'page-head')
  head.append(el('p', 'kicker', t(ARTIFACT_KICKER[a.type] ?? 'Shared content')), el('h1', '', snap.title || t('Untitled')))
  if (facts.length) head.append(el('p', 'meta', facts.join(' · ')))
  // PDFs need width; text, Markdown and images stay in the reading width
  app.classList.toggle('wide', a.type === 'pdf')
  const parts = [head, artifactSection(a)]
  // Copying only works for Markdown (becomes a doc); pages, PDFs and images stay a view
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

/** Password link: ask for the password; the derivation (Argon2id) and decryption run only here in the browser */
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
// different key in the same address (only the fragment changed) → decrypt again
window.addEventListener('hashchange', () => {
  document.body.classList.remove('viewer')
  showStatus(t('Decrypting …'))
  main()
})
