// Web-Ansicht eines Links: holt die verschlossene Momentaufnahme und entschlüsselt sie hier im Browser.
// Der Schlüssel steht nur im Fragment (#…) und verlässt den Browser nie. Inhalte werden ausschließlich per
// textContent/createElement eingesetzt – nie als HTML (Markdown: markdown.js). Gebündelt von build.mjs nach web/dist/link.js.
import { LinkPasswordError, isPasswordLink, openLink } from '../../packages/protocol/src/share.ts'
import { appLink } from './app-link.js'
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
      `Du kannst ${snap.copy ? 'diese Kopie' : 'diese Momentaufnahme'} als eigenes Projekt in ${PRODUCT} übernehmen – unabhängig vom Original, ohne Konto. ` +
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

function render(snap, expiresAt, withPassword) {
  document.title = `${snap.title || 'Ohne Titel'} – ${PRODUCT}`
  const count = snap.threads.length
  const facts = [`Stand vom ${when(snap.createdAt)}`]
  if (count > 1) facts.push(`${count} Unterhaltungen`)
  if (expiresAt) facts.push(`Link läuft am ${day(expiresAt)} ab`)
  const head = el('header', 'page-head')
  head.append(el('p', 'kicker', snap.copy ? 'Geteilte Kopie' : 'Geteilte Momentaufnahme'), el('h1', '', snap.title || 'Ohne Titel'), el('p', 'meta', facts.join(' · ')))
  const parts = [head]
  if (count === 0) parts.push(el('p', 'status', 'Diese Momentaufnahme enthält keine Unterhaltungen.'))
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
  parts.push(importBox(snap, withPassword))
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
