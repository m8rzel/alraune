// Konto-Seiten (/konto): ohne Framework und ohne Build. Alles, was vom Server kommt, landet als Text im DOM (nie als HTML).
// Jede Anfrage trägt X-Alraune-Web: 1 – ohne diesen Kopf nimmt der Server die Browser-Sitzung nicht an (CSRF-Schutz).

const app = document.getElementById('app')
const who = document.getElementById('who')

// ---------- Bausteine ----------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c))
  return el
}
const status = (text, error = false) => h('p', { class: error ? 'status error' : 'status', role: error ? 'alert' : 'status' }, text)
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–')
/** „1. Januar 2027 um 11:00“ (Ortszeit des Browsers) */
const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString('de-DE', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmtBytes = (n) => {
  if (n === null || n === undefined) return 'unbegrenzt'
  // wie in der App (shareModel.formatBytes): Zehnerpotenzen
  const u = ['Byte', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000
    i++
  }
  return `${i === 0 ? Math.round(v) : v.toLocaleString('de-DE', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${u[i]}`
}
const fmtLimit = (v) => (v === null || v === undefined ? 'unbegrenzt' : String(v))
/** 1 Bereich, 2 Bereiche */
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`
const money = (amount, currency) => {
  try {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: (currency || 'EUR').toUpperCase() }).format(amount)
  } catch {
    return `${amount} ${currency}`
  }
}

class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Fehler ${status}`)
    this.status = status
    this.body = body
  }
}
async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'x-alraune-web': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (r.status === 204) return null
  let data = null
  try {
    data = await r.json()
  } catch {
    data = null
  }
  if (!r.ok) throw new ApiError(r.status, data)
  return data
}

/** Knopf, der während der Aktion gesperrt ist und Fehler neben sich anzeigt */
function action(label, fn, opts = {}) {
  const out = h('span', { class: 'status' })
  const btn = h('button', { type: opts.submit ? 'submit' : 'button', class: opts.class }, label)
  btn.addEventListener('click', async (e) => {
    if (opts.submit) return
    e.preventDefault()
    await run(btn, out, fn)
  })
  return { btn, out }
}
async function run(btn, out, fn) {
  btn.disabled = true
  out.textContent = ''
  out.className = 'status'
  try {
    const msg = await fn()
    if (typeof msg === 'string') out.textContent = msg
  } catch (e) {
    out.textContent = e instanceof Error ? e.message : 'Fehler'
    out.className = 'status error'
  } finally {
    btn.disabled = false
  }
}

// ---------- base64url für WebAuthn ----------
const toBuf = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
  return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer
}
const toB64u = (buf) => {
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const hasPasskeys = () => typeof window.PublicKeyCredential === 'function' && !!navigator.credentials

// ---------- Anmelden ----------
function loginView(message) {
  who.textContent = 'Konto'
  const email = h('input', { type: 'email', id: 'email', name: 'email', autocomplete: 'email webauthn', required: true, placeholder: 'name@example.org' })
  const out = h('p', { class: 'status' })
  const send = h('button', { type: 'submit' }, 'Anmeldelink schicken')
  const form = h('form', { class: 'form' }, h('label', { for: 'email' }, 'E-Mail-Adresse'), email, send, out)
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void run(send, out, async () => {
      await api('POST', '/v1/web/auth/email', { email: email.value.trim() })
      form.replaceChildren(status(`Wenn es für ${email.value.trim()} ein Konto gibt oder geben darf, ist ein Anmeldelink unterwegs. Er gilt 15 Minuten und nur einmal.`))
    })
  })
  const pk = action('Mit Passkey anmelden', async () => {
    await passkeyLogin()
    await start()
  }, { class: 'secondary' })
  app.replaceChildren(
    h(
      'section',
      { class: 'notice' },
      h('h1', {}, 'Konto'),
      h('p', { class: 'meta' }, 'Abo, Rechnungen, Organisation, Passkeys, Export und Löschen.'),
      message ? status(message, true) : null,
      form,
      hasPasskeys() ? [h('p', { class: 'or' }, 'oder'), h('div', { class: 'row' }, pk.btn, pk.out)] : null,
    ),
  )
}

async function passkeyLogin() {
  const o = await api('POST', '/v1/web/passkey/login/options', {})
  const pk = o.publicKey
  const cred = await navigator.credentials.get({
    publicKey: { challenge: toBuf(pk.challenge), rpId: pk.rpId, timeout: pk.timeout, userVerification: pk.userVerification, allowCredentials: [] },
  })
  if (!cred) throw new Error('Abgebrochen')
  const r = cred.response
  await api('POST', '/v1/web/passkey/login/verify', {
    challengeId: o.challengeId,
    credential: {
      id: cred.id,
      response: {
        clientDataJSON: toB64u(r.clientDataJSON),
        authenticatorData: toB64u(r.authenticatorData),
        signature: toB64u(r.signature),
        userHandle: r.userHandle ? toB64u(r.userHandle) : null,
      },
    },
  })
}

// ---------- Bereiche der Seite ----------
const SECTIONS = [
  ['abo', 'Abo'],
  ['rechnungen', 'Rechnungen'],
  ['organisation', 'Organisation'],
  ['passkeys', 'Passkeys'],
  ['export', 'Daten exportieren'],
  ['loeschen', 'Konto löschen'],
]
let session = null
/** einmalige Meldung über dem nächsten Bereich (z. B. nach „Löschen zurücknehmen“) */
let flash = null

function pageHead() {
  const logout = action('Abmelden', async () => {
    await api('POST', '/v1/web/auth/logout', {})
    session = null
    loginView()
  }, { class: 'secondary' })
  return h('div', { class: 'page-head' }, h('p', { class: 'kicker' }, session.server), h('div', { class: 'row' }, h('h1', { class: 'grow' }, session.account.email), logout.btn))
}

function shell(current, ...content) {
  const nav = h('ul', { class: 'tabs', role: 'list' }, ...SECTIONS.map(([id, label]) => h('li', {}, h('a', { href: `#${id}`, 'aria-current': id === current ? 'page' : null }, label))))
  const note = flash ? h('p', { class: 'hint ok-text', role: 'status' }, flash) : null
  flash = null
  app.replaceChildren(...[pageHead(), nav, note, ...content].filter(Boolean))
}

// Konto zum Löschen vorgemerkt: nur Datum, „Löschen zurücknehmen“ und Export – Abo und Organisation sind gesperrt
function pendingView() {
  const at = fmtDateTime(session.deletion.deleteAt)
  const restore = action('Löschen zurücknehmen', async () => {
    await api('POST', '/v1/web/account/restore', {})
    session = await api('GET', '/v1/web/session')
    flash = 'Löschen zurückgenommen – dein Konto ist wieder freigegeben. Die App gleicht beim nächsten Start oder Abgleich wieder ab.'
    history.replaceState(null, '', '/konto')
    render()
  })
  app.replaceChildren(
    pageHead(),
    h(
      'section',
      { class: 'card danger', id: 'vorgemerkt' },
      h('p', { class: 'pill warn' }, 'Zum Löschen vorgemerkt'),
      h('h2', {}, `Wird am ${at} gelöscht`),
      h('p', {}, 'Dann löscht der Server dein Konto und alles, was er dazu speichert – endgültig.'),
      h(
        'p',
        { class: 'meta' },
        'Bis dahin ist das Konto gesperrt: Die App gleicht nichts ab, Abo und Organisation lassen sich nicht ändern. Geteilte Projekte sehen die anderen Mitglieder weiter. Die Daten auf deinen Geräten bleiben unberührt.',
      ),
      h('div', { class: 'row' }, restore.btn, restore.out),
    ),
    h(
      'section',
      { class: 'card', id: 'export' },
      h('h2', {}, 'Vorher sichern'),
      h('p', {}, 'Alles, was der Server zu deinem Konto speichert, als ZIP (verschlüsselt wie auf dem Server).'),
      h('a', { class: 'button secondary', href: '/v1/web/account/export', download: '' }, 'ZIP herunterladen'),
    ),
  )
}

async function sectionAbo() {
  const card = h('section', { class: 'card', id: 'abo' }, h('h2', {}, 'Abo'), status('Wird geladen …'))
  shell('abo', card)
  let b
  try {
    b = await api('GET', '/v1/billing')
  } catch (e) {
    card.replaceChildren(h('h2', {}, 'Abo'), status(e.message, true))
    return
  }
  const current = b.plans.find((p) => p.tier === b.tier)
  const statusText = { active: 'aktiv', trialing: 'Testphase', past_due: 'Zahlung offen', canceled: 'gekündigt', none: 'kein Abo' }[b.status] ?? b.status
  const meter = (used, limit) => h('div', { class: 'meter' }, h('span', { style: null, 'data-pct': limit ? Math.min(100, Math.round((used / limit) * 100)) : 0 }))
  const usage = h(
    'div',
    { class: 'usage' },
    h('div', {}, h('div', {}, `Speicher: ${fmtBytes(b.usage.storageBytes)} von ${fmtBytes(b.limits.storageBytes)}`), meter(b.usage.storageBytes, b.limits.storageBytes)),
    h('div', {}, h('div', {}, `Geräte: ${b.usage.devices} von ${fmtLimit(b.limits.devices)}`), meter(b.usage.devices, b.limits.devices)),
    h('div', {}, h('div', {}, `Links: ${b.usage.links} von ${fmtLimit(b.limits.links)}`), meter(b.usage.links, b.limits.links)),
  )
  const children = [
    h('h2', {}, 'Abo'),
    h(
      'p',
      {},
      'Stufe ',
      h('b', {}, current?.name ?? b.tier),
      ' ',
      h('span', { class: `pill ${b.status === 'active' || b.status === 'trialing' ? 'ok' : b.status === 'past_due' ? 'warn' : ''}` }, statusText),
      b.renewsAt ? h('span', { class: 'meta' }, ` · verlängert sich am ${fmtDate(b.renewsAt)}`) : null,
    ),
    usage,
  ]
  if (!b.hosted) {
    children.push(h('p', { class: 'hint' }, 'Dieser Server ist selbst gehostet und bietet kein Abo an – es gibt keine Grenzen.'))
  } else {
    if (b.status !== 'none' && b.status !== 'canceled') {
      const portal = action('Abo verwalten oder kündigen', async () => {
        const r = await api('POST', '/v1/billing/portal', {})
        location.assign(r.url)
      }, { class: 'secondary' })
      children.push(h('div', { class: 'row' }, portal.btn, portal.out))
    }
    if (b.provider === 'mock') children.push(h('p', { class: 'hint' }, 'Testbetrieb: Zahlungen laufen über eine Attrappe, es fließt kein Geld.'))
    const plans = h('div', { class: 'plans' })
    for (const p of b.plans) {
      const isCurrent = p.tier === b.tier
      const price = p.priceMonthly === null ? 'auf Anfrage' : p.priceMonthly === 0 ? 'kostenlos' : `${money(p.priceMonthly, p.currency)} / Monat`
      const box = h(
        'div',
        { class: isCurrent ? 'plan current' : 'plan' },
        h('b', {}, p.name),
        h('span', { class: 'price' }, price),
        p.priceYearly ? h('span', { class: 'meta' }, `oder ${money(p.priceYearly, p.currency)} / Jahr`) : null,
        h(
          'ul',
          {},
          h('li', {}, `Speicher: ${fmtBytes(p.limits.storageBytes)}`),
          h('li', {}, `Geräte: ${fmtLimit(p.limits.devices)}`),
          h('li', {}, `Links: ${fmtLimit(p.limits.links)}`),
          p.limits.orgs ? h('li', {}, `Organisationen${p.limits.seats ? ` bis ${p.limits.seats} Plätze` : ''}`) : null,
        ),
      )
      if (isCurrent) box.append(h('span', { class: 'pill ok' }, 'gebucht'))
      else if (p.tier !== 'free' && p.priceMonthly !== null) {
        const buy = (interval) =>
          action(interval === 'year' ? 'Jährlich' : 'Monatlich', async () => {
            const r = await api('POST', '/v1/billing/checkout', { tier: p.tier, interval })
            location.assign(r.url)
          }, { class: interval === 'year' ? 'secondary' : undefined })
        const m = buy('month')
        const y = p.priceYearly ? buy('year') : null
        box.append(h('div', { class: 'row' }, m.btn, y?.btn), m.out, y?.out)
      }
      plans.append(box)
    }
    children.push(h('h2', { class: 'or' }, 'Stufen'), plans)
  }
  card.replaceChildren(...children)
  // Breite der Balken ohne Inline-Style (CSP style-src 'self'): über die CSSOM-Eigenschaft
  for (const s of card.querySelectorAll('.meter > span')) s.style.width = `${s.dataset.pct}%`
}

async function sectionInvoices() {
  const card = h('section', { class: 'card', id: 'rechnungen' }, h('h2', {}, 'Rechnungen'), status('Wird geladen …'))
  shell('rechnungen', card)
  let list
  try {
    const r = await api('GET', '/v1/billing/invoices')
    list = Array.isArray(r) ? r : []
  } catch (e) {
    if (e.status === 404) {
      card.replaceChildren(h('h2', {}, 'Rechnungen'), h('p', { class: 'meta' }, 'Rechnungen erscheinen hier, sobald die Zahlungsanbindung sie liefert. Bis dahin findest du sie unter „Abo verwalten“.'))
      return
    }
    card.replaceChildren(h('h2', {}, 'Rechnungen'), status(e.message, true))
    return
  }
  const safeUrl = (u) => {
    try {
      const x = new URL(u, location.origin)
      return x.protocol === 'https:' || x.origin === location.origin ? x.toString() : null
    } catch {
      return null
    }
  }
  card.replaceChildren(
    h('h2', {}, 'Rechnungen'),
    list.length === 0
      ? h('p', { class: 'meta' }, 'Noch keine Rechnungen.')
      : h(
          'ul',
          { class: 'list' },
          ...list.map((i) => {
            const url = i.url ? safeUrl(i.url) : null
            return h(
              'li',
              {},
              h('span', { class: 'grow' }, `${fmtDate(i.createdAt)} · ${i.number ?? i.id}`),
              // InvoiceWire: Betrag in Cent
              h('span', {}, typeof i.amount === 'number' ? money(i.amount / 100, i.currency) : ''),
              h('span', { class: `pill ${i.status === 'paid' ? 'ok' : ''}` }, INVOICE_STATUS[i.status] ?? ''),
              url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Rechnung') : null,
            )
          }),
        ),
  )
}

const INVOICE_STATUS = { paid: 'bezahlt', open: 'offen', failed: 'fehlgeschlagen', void: 'storniert' }

const ROLE = { owner: 'Besitzer', admin: 'Admin', member: 'Mitglied' }

async function sectionOrgs() {
  const card = h('section', { class: 'card', id: 'organisation' }, h('h2', {}, 'Organisation und Sitze'), status('Wird geladen …'))
  shell('organisation', card)
  let orgs
  try {
    orgs = await api('GET', '/v1/orgs')
  } catch (e) {
    card.replaceChildren(h('h2', {}, 'Organisation und Sitze'), status(e.message, true))
    return
  }
  const children = [
    h('h2', {}, 'Organisation und Sitze'),
    h('p', { class: 'meta' }, 'Namen von Organisationen und Teams sind verschlüsselt und nur in der App lesbar. Anlegen und Schlüssel verteilen geht in der App.'),
  ]
  if (orgs.length === 0) children.push(h('p', {}, 'Du bist in keiner Organisation.'))
  for (const o of orgs) {
    let d
    try {
      d = await api('GET', `/v1/orgs/${encodeURIComponent(o.id)}`)
    } catch (e) {
      children.push(status(e.message, true))
      continue
    }
    const seats = d.seats.limit === null ? `${d.seats.used} Plätze belegt` : `${d.seats.used} von ${d.seats.limit} Plätzen belegt`
    const box = h(
      'div',
      { class: 'card' },
      h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Organisation ', h('span', { class: 'mono' }, o.id.slice(0, 8))), h('span', { class: 'pill' }, ROLE[o.role] ?? o.role), h('span', { class: 'pill' }, o.tier)),
      h('p', { class: 'meta' }, seats),
      h('ul', { class: 'list' }, ...d.members.filter((m) => m.email).map((m) => h('li', {}, h('span', { class: 'grow' }, m.email), h('span', { class: 'pill' }, ROLE[m.role] ?? m.role), m.awaitingKeys ? h('span', { class: 'pill warn' }, 'wartet auf Schlüssel') : null))),
    )
    if (d.invites.length) {
      box.append(h('p', { class: 'meta' }, 'Offene Einladungen'), h('ul', { class: 'list' }, ...d.invites.map((i) => h('li', {}, h('span', { class: 'grow' }, i.email), h('span', { class: 'meta' }, `bis ${fmtDate(i.expiresAt)}`)))))
    }
    if (o.role === 'owner' || o.role === 'admin') {
      const email = h('input', { type: 'email', required: true, placeholder: 'name@example.org', 'aria-label': 'E-Mail-Adresse für die Einladung' })
      const send = h('button', { type: 'submit' }, 'Einladen')
      const out = h('span', { class: 'status' })
      const form = h('form', { class: 'row' }, h('span', { class: 'grow' }, email), send, out)
      form.addEventListener('submit', (e) => {
        e.preventDefault()
        void run(send, out, async () => {
          await api('POST', `/v1/orgs/${encodeURIComponent(o.id)}/invites`, { email: email.value.trim(), role: 'member' })
          void sectionOrgs()
        })
      })
      box.append(form)
    }
    children.push(box)
  }
  card.replaceChildren(...children)
}

async function sectionPasskeys() {
  const card = h('section', { class: 'card', id: 'passkeys' }, h('h2', {}, 'Passkeys'), status('Wird geladen …'))
  shell('passkeys', card)
  let list
  try {
    list = await api('GET', '/v1/web/passkeys')
  } catch (e) {
    card.replaceChildren(h('h2', {}, 'Passkeys'), status(e.message, true))
    return
  }
  const add = action('Passkey hinzufügen', async () => {
    const o = await api('POST', '/v1/web/passkeys/options', {})
    const pk = o.publicKey
    const cred = await navigator.credentials.create({
      publicKey: {
        ...pk,
        challenge: toBuf(pk.challenge),
        user: { ...pk.user, id: toBuf(pk.user.id) },
        excludeCredentials: pk.excludeCredentials.map((c) => ({ ...c, id: toBuf(c.id) })),
      },
    })
    if (!cred) throw new Error('Abgebrochen')
    await api('POST', '/v1/web/passkeys', {
      challengeId: o.challengeId,
      name: name.value.trim() || 'Passkey',
      credential: {
        id: cred.id,
        response: {
          clientDataJSON: toB64u(cred.response.clientDataJSON),
          attestationObject: toB64u(cred.response.attestationObject),
          transports: typeof cred.response.getTransports === 'function' ? cred.response.getTransports() : [],
        },
      },
    })
    void sectionPasskeys()
  })
  const name = h('input', { type: 'text', maxlength: 60, placeholder: 'Name, z. B. „MacBook“', 'aria-label': 'Name des Passkeys' })
  card.replaceChildren(
    h('h2', {}, 'Passkeys'),
    h('p', { class: 'meta' }, 'Mit einem Passkey meldest du dich hier ohne E-Mail an – per Fingerabdruck, Gesicht oder Geräte-PIN.'),
    list.length === 0
      ? h('p', {}, 'Noch kein Passkey.')
      : h(
          'ul',
          { class: 'list' },
          ...list.map((p) => {
            const del = action('Entfernen', async () => {
              await api('DELETE', `/v1/web/passkeys/${encodeURIComponent(p.id)}`)
              void sectionPasskeys()
            }, { class: 'secondary' })
            return h('li', {}, h('span', { class: 'grow' }, p.name), h('span', { class: 'meta' }, `angelegt ${fmtDate(p.createdAt)} · ${p.lastUsedAt ? `zuletzt ${fmtDate(p.lastUsedAt)}` : 'noch nicht benutzt'}`), del.btn, del.out)
          }),
        ),
    !session.passkeys
      ? h('p', { class: 'hint' }, 'Passkeys brauchen PUBLIC_URL in der Server-Konfiguration.')
      : hasPasskeys()
        ? h('div', { class: 'form' }, name, h('div', { class: 'row' }, add.btn, add.out))
        : h('p', { class: 'hint' }, 'Dieser Browser unterstützt keine Passkeys.'),
  )
}

function sectionExport() {
  shell(
    'export',
    h(
      'section',
      { class: 'card', id: 'export' },
      h('h2', {}, 'Daten exportieren'),
      h('p', {}, 'Lädt alles, was der Server zu deinem Konto speichert, als ZIP: Konto, Geräte, Bereiche, Objekte, alle Einträge und Dateien.'),
      h(
        'p',
        { class: 'hint' },
        'Ehrlich gesagt: Inhalte liegen auf dem Server nur verschlüsselt. Der Export enthält deshalb Chiffrat – lesbar wird es nur mit deinen Schlüsseln. Einen Export im Klartext macht die App.',
      ),
      h('a', { class: 'button', href: '/v1/web/account/export', download: '' }, 'ZIP herunterladen'),
    ),
  )
}

async function sectionDelete() {
  const card = h('section', { class: 'card danger', id: 'loeschen' }, h('h2', {}, 'Konto löschen'), status('Wird geladen …'))
  shell('loeschen', card)
  let p
  try {
    p = await api('GET', '/v1/web/account/deletion')
  } catch (e) {
    card.replaceChildren(h('h2', {}, 'Konto löschen'), status(e.message, true))
    return
  }
  const grace = p.graceDays > 0
  const children = [
    h('h2', {}, 'Konto löschen'),
    h(
      'p',
      {},
      grace ? `Löscht dein Konto und alle Server-Daten nach ${count(p.graceDays, 'Tag', 'Tagen')} Karenzzeit: ` : 'Löscht dein Konto und alle Server-Daten sofort: ',
      `${[count(p.deleteSpaces, 'eigener Bereich samt Einträgen und Dateien', 'eigene Bereiche samt Einträgen und Dateien'), count(p.devices, 'Gerät', 'Geräte'), p.passkeys ? count(p.passkeys, 'Passkey', 'Passkeys') : null, 'alle Sitzungen und Links'].filter(Boolean).join(', ')}. `,
      p.leaveSpaces ? `Aus ${count(p.leaveSpaces, 'geteiltem Bereich', 'geteilten Bereichen')} trittst du aus – die anderen behalten ihn. ` : '',
      p.deleteOrgs ? `${count(p.deleteOrgs, 'Organisation', 'Organisationen')} ohne weitere Mitglieder ${p.deleteOrgs === 1 ? 'verschwindet' : 'verschwinden'} mit. ` : '',
    ),
    grace
      ? h(
          'p',
          { class: 'hint' },
          `Bis dahin ist das Konto gesperrt – die App gleicht nichts mehr ab. Du bekommst eine Mail mit dem Datum. Zurücknehmen kannst du es bis zum Ablauf hier auf den Konto-Seiten (anmelden per E-Mail-Link oder Passkey).`,
        )
      : null,
    h('p', { class: 'meta' }, 'Projekt- und Organisationsnamen sind verschlüsselt – hier steht deshalb nur eine Kennung. Die Daten auf deinen Geräten bleiben unberührt. Sicherungen des Servers rotieren; dort ist das Konto nach Ablauf ihrer Aufbewahrung verschwunden.'),
  ]
  if (p.blockers.length) {
    children.push(
      h('p', { class: 'status error' }, 'Vorher noch erledigen:'),
      h(
        'ul',
        { class: 'list' },
        ...p.blockers.map((b) =>
          h(
            'li',
            {},
            b.kind === 'subscription'
              ? 'Laufendes Abo kündigen (unter „Abo“ → „Abo verwalten“).'
              : b.kind === 'org'
                ? `Organisation (Kennung ${b.id.slice(0, 8)}…): Du bist der einzige Besitzer, dazu ${count(b.others, 'weiteres Mitglied', 'weitere Mitglieder')}. Übergib die Besitzerrolle in der App unter Einstellungen → Organisation.`
                : `Geteiltes Projekt (Kennung ${b.id.slice(0, 8)}…): Du bist der einzige Besitzer, dazu ${count(b.others, 'weiteres Mitglied', 'weitere Mitglieder')}. Übergib es in der App im Teilen-Dialog oder entferne die Mitglieder.`,
          ),
        ),
      ),
    )
  } else if (Date.parse(p.freshUntil) < Date.now()) {
    const again = action('Abmelden und neu anmelden', async () => {
      await api('POST', '/v1/web/auth/logout', {})
      loginView('Zum Löschen bitte frisch anmelden.')
    }, { class: 'secondary' })
    children.push(h('p', { class: 'hint' }, 'Zur Sicherheit muss deine Anmeldung jünger als 30 Minuten sein.'), again.btn)
  } else {
    const confirm = h('input', { type: 'email', id: 'confirm', autocomplete: 'off', required: true })
    const del = h('button', { type: 'submit', class: 'danger' }, grace ? `Konto zum Löschen vormerken` : 'Konto endgültig löschen')
    const out = h('p', { class: 'status' })
    const form = h('form', { class: 'form' }, h('label', { for: 'confirm' }, `Zur Bestätigung „${p.email}“ eintippen`), confirm, del, out)
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      void run(del, out, async () => {
        const r = await api('DELETE', '/v1/web/account', { confirm: confirm.value.trim() })
        if (r && r.scheduled) {
          session = await api('GET', '/v1/web/session')
          history.replaceState(null, '', '/konto')
          return render()
        }
        session = null
        who.textContent = 'Konto'
        app.replaceChildren(h('section', { class: 'notice' }, h('h1', {}, 'Konto gelöscht'), h('p', {}, 'Dein Konto und die Server-Daten sind gelöscht. Du kannst das Fenster schließen.')))
      })
    })
    children.push(form)
  }
  card.replaceChildren(...children)
}

const RENDER = { abo: sectionAbo, rechnungen: sectionInvoices, organisation: sectionOrgs, passkeys: sectionPasskeys, export: sectionExport, loeschen: sectionDelete }
function render() {
  if (!session) return
  if (session.deletion) return pendingView()
  const id = location.hash.slice(1)
  void (RENDER[id] ?? sectionAbo)()
}
window.addEventListener('hashchange', render)

// ---------- Start ----------
async function start() {
  try {
    session = await api('GET', '/v1/web/session')
  } catch (e) {
    if (e.status === 401 || e.status === 403) return loginView()
    app.replaceChildren(status(e.message, true))
    return
  }
  who.textContent = 'Angemeldet'
  render()
}

async function boot() {
  // Anmeldelink (E-Mail oder Übergabe aus der App): Geheimnis steht hinter „#“, wird sofort aus der Adresse entfernt
  if (location.pathname === '/konto/anmelden') {
    const params = new URLSearchParams(location.hash.slice(1))
    const token = params.get('t')
    const section = params.get('s')
    history.replaceState(null, '', `/konto${section && RENDER[section] ? `#${section}` : ''}`)
    if (token) {
      try {
        await api('POST', '/v1/web/auth/verify', { token })
      } catch (e) {
        return loginView(e.message)
      }
    }
  }
  await start()
}
void boot()
