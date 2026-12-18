// Web-Ansicht eines Links: holt die verschlossene Momentaufnahme und entschlüsselt sie hier im Browser.
// Der Schlüssel steht nur im Fragment (#…) und verlässt den Browser nie. Inhalte werden ausschließlich per
// textContent eingesetzt – nie als HTML. Gebündelt von build.mjs nach web/dist/link.js.
import { LinkPasswordError, isPasswordLink, openLink } from '../../packages/protocol/src/share.ts'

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

function when(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
}

function render(snap) {
  document.title = `${snap.title || 'Ohne Titel'} – Alraune`
  const parts = [el('h1', '', snap.title || 'Ohne Titel'), el('p', 'meta', `Momentaufnahme vom ${when(snap.createdAt)}`)]
  if (snap.threads.length === 0) parts.push(el('p', 'status', 'Diese Momentaufnahme enthält keine Unterhaltungen.'))
  for (const t of snap.threads) {
    const section = el('section')
    section.append(el('h2', '', t.title || 'Unterhaltung'))
    for (const m of t.messages) {
      const box = el('article', m.role === 'user' ? 'message user' : 'message')
      const at = when(m.at)
      box.append(el('div', 'who', (m.role === 'user' ? 'Frage' : 'Antwort') + (at ? ` · ${at}` : '')), el('div', 'text', m.text))
      section.append(box)
    }
    parts.push(section)
  }
  app.replaceChildren(...parts)
}

async function main() {
  const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '')
  const key = location.hash.slice(1)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return showStatus('Diese Adresse ist kein gültiger Link.', true)
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return showStatus('Der Schlüssel fehlt in der Adresse (Teil hinter „#“). Bitte den vollständigen Link öffnen.', true)
  let res
  try {
    res = await fetch(`/v1/links/${encodeURIComponent(id)}/body`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' })
  } catch {
    return showStatus('Der Server ist nicht erreichbar.', true)
  }
  if (res.status === 404) return showStatus('Dieser Link ist abgelaufen oder wurde gelöscht.', true)
  if (res.status === 429) return showStatus('Zu viele Abrufe – bitte kurz warten und neu laden.', true)
  if (!res.ok) return showStatus('Der Link ließ sich nicht laden.', true)
  let body
  try {
    body = (await res.json()).body
  } catch {
    return showStatus('Der Link ließ sich nicht laden.', true)
  }
  if (isPasswordLink(body)) return askPassword(key, id, body)
  try {
    render(await openLink(key, id, body))
  } catch {
    showStatus('Entschlüsseln fehlgeschlagen – ist der Link vollständig und unverändert?', true)
  }
}

/** Passwort-Link: Passwort abfragen; die Ableitung (Argon2id) und das Entschlüsseln laufen nur hier im Browser */
function askPassword(key, id, body, hint) {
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
  const parts = [el('h1', '', 'Geschützter Link'), el('p', 'meta', 'Dieser Link ist zusätzlich mit einem Passwort geschützt. Das Passwort bekommst du getrennt von der Adresse.')]
  if (hint) parts.push(el('p', 'status error', hint))
  form.append(label, input, button)
  parts.push(form)
  app.replaceChildren(...parts)
  input.focus()
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    button.disabled = true
    input.disabled = true
    button.textContent = 'Wird entschlüsselt …'
    try {
      render(await openLink(key, id, body, input.value))
    } catch (err) {
      if (err instanceof LinkPasswordError) return askPassword(key, id, body, 'Das Passwort ist falsch.')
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
