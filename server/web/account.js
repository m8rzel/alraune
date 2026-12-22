// Account pages (/konto): no framework and no build. Everything that comes from the server ends up in the DOM as text (never as HTML).
// Every request carries X-Alraune-Web: 1 – without this header the server does not accept the browser session (CSRF protection).
// Texts: English source with t()/tn() from i18n.js (German for browsers set to German).
import { localeTag, localizeDocument, t, tn } from './i18n.js'

localizeDocument()

const app = document.getElementById('app')
const who = document.getElementById('who')

// ---------- Building blocks ----------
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
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(localeTag(), { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–')
/** "January 1, 2027 at 11:00" (browser's local time) */
const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmtBytes = (n) => {
  if (n === null || n === undefined) return t('unlimited')
  // as in the app (shareModel.formatBytes): powers of ten
  const u = [t('bytes'), 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000
    i++
  }
  return `${i === 0 ? Math.round(v) : v.toLocaleString(localeTag(), { maximumFractionDigits: v < 10 ? 1 : 0 })} ${u[i]}`
}
const fmtLimit = (v) => (v === null || v === undefined ? t('unlimited') : String(v))
const money = (amount, currency) => {
  try {
    return new Intl.NumberFormat(localeTag(), { style: 'currency', currency: (currency || 'EUR').toUpperCase() }).format(amount)
  } catch {
    return `${amount} ${currency}`
  }
}

class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || t('Error {status}', { status }))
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

/** Button that is disabled during the action and shows errors next to itself */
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
    out.textContent = e instanceof Error ? e.message : t('Error')
    out.className = 'status error'
  } finally {
    btn.disabled = false
  }
}

// ---------- base64url for WebAuthn ----------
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

// ---------- Sign-in ----------
function loginView(message) {
  who.textContent = t('Account')
  const email = h('input', { type: 'email', id: 'email', name: 'email', autocomplete: 'email webauthn', required: true, placeholder: 'name@example.org' })
  const out = h('p', { class: 'status' })
  const send = h('button', { type: 'submit' }, t('Send sign-in link'))
  const form = h('form', { class: 'form' }, h('label', { for: 'email' }, t('Email address')), email, send, out)
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void run(send, out, async () => {
      await api('POST', '/v1/web/auth/email', { email: email.value.trim() })
      form.replaceChildren(status(t('If an account exists or may be created for {email}, a sign-in link is on its way. It is valid for 15 minutes and can only be used once.', { email: email.value.trim() })))
    })
  })
  const pk = action(t('Sign in with passkey'), async () => {
    await passkeyLogin()
    await start()
  }, { class: 'secondary' })
  app.replaceChildren(
    h(
      'section',
      { class: 'notice' },
      h('h1', {}, t('Account')),
      h('p', { class: 'meta' }, t('Subscription, invoices, organization, passkeys, export and deletion.')),
      message ? status(message, true) : null,
      form,
      hasPasskeys() ? [h('p', { class: 'or' }, t('or')), h('div', { class: 'row' }, pk.btn, pk.out)] : null,
    ),
  )
}

async function passkeyLogin() {
  const o = await api('POST', '/v1/web/passkey/login/options', {})
  const pk = o.publicKey
  const cred = await navigator.credentials.get({
    publicKey: { challenge: toBuf(pk.challenge), rpId: pk.rpId, timeout: pk.timeout, userVerification: pk.userVerification, allowCredentials: [] },
  })
  if (!cred) throw new Error(t('Canceled'))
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

// ---------- Sections of the page ----------
const SECTIONS = [
  ['abo', 'Subscription'],
  ['rechnungen', 'Invoices'],
  ['organisation', 'Organization'],
  ['passkeys', 'Passkeys'],
  ['export', 'Export data'],
  ['loeschen', 'Delete account'],
]
let session = null
/** one-time notice above the next section (e.g. after "Undo deletion") */
let flash = null

function pageHead() {
  const logout = action(t('Sign out'), async () => {
    await api('POST', '/v1/web/auth/logout', {})
    session = null
    loginView()
  }, { class: 'secondary' })
  return h('div', { class: 'page-head' }, h('p', { class: 'kicker' }, session.server), h('div', { class: 'row' }, h('h1', { class: 'grow' }, session.account.email), logout.btn))
}

function shell(current, ...content) {
  const nav = h('ul', { class: 'tabs', role: 'list' }, ...SECTIONS.map(([id, label]) => h('li', {}, h('a', { href: `#${id}`, 'aria-current': id === current ? 'page' : null }, t(label)))))
  const note = flash ? h('p', { class: 'hint ok-text', role: 'status' }, flash) : null
  flash = null
  app.replaceChildren(...[pageHead(), nav, note, ...content].filter(Boolean))
}

// Account scheduled for deletion: only date, "Undo deletion" and export – subscription and organization are locked
function pendingView() {
  const at = fmtDateTime(session.deletion.deleteAt)
  const restore = action(t('Cancel deletion'), async () => {
    await api('POST', '/v1/web/account/restore', {})
    session = await api('GET', '/v1/web/session')
    flash = t('Deletion canceled – your account is unlocked again. The app syncs again on its next start or sync.')
    history.replaceState(null, '', '/konto')
    render()
  })
  app.replaceChildren(
    pageHead(),
    h(
      'section',
      { class: 'card danger', id: 'vorgemerkt' },
      h('p', { class: 'pill warn' }, t('Scheduled for deletion')),
      h('h2', {}, t('Will be deleted on {date}', { date: at })),
      h('p', {}, t('Then the server deletes your account and everything it stores for it – permanently.')),
      h(
        'p',
        { class: 'meta' },
        t('Until then the account is locked: the app does not sync, and subscription and organization cannot be changed. Other members still see shared projects. The data on your devices stays untouched.'),
      ),
      h('div', { class: 'row' }, restore.btn, restore.out),
    ),
    h(
      'section',
      { class: 'card', id: 'export' },
      h('h2', {}, t('Back up first')),
      h('p', {}, t('Everything the server stores for your account, as a ZIP (encrypted as on the server).')),
      h('a', { class: 'button secondary', href: '/v1/web/account/export', download: '' }, t('Download ZIP')),
    ),
  )
}

async function sectionAbo() {
  const card = h('section', { class: 'card', id: 'abo' }, h('h2', {}, t('Subscription')), status(t('Loading …')))
  shell('abo', card)
  let b
  try {
    b = await api('GET', '/v1/billing')
  } catch (e) {
    card.replaceChildren(h('h2', {}, t('Subscription')), status(e.message, true))
    return
  }
  const current = b.plans.find((p) => p.tier === b.tier)
  const statusText = STATUS[b.status] ? t(STATUS[b.status]) : b.status
  const meter = (used, limit) => h('div', { class: 'meter' }, h('span', { style: null, 'data-pct': limit ? Math.min(100, Math.round((used / limit) * 100)) : 0 }))
  const usage = h(
    'div',
    { class: 'usage' },
    h('div', {}, h('div', {}, t('Storage: {used} of {limit}', { used: fmtBytes(b.usage.storageBytes), limit: fmtBytes(b.limits.storageBytes) })), meter(b.usage.storageBytes, b.limits.storageBytes)),
    h('div', {}, h('div', {}, t('Devices: {used} of {limit}', { used: b.usage.devices, limit: fmtLimit(b.limits.devices) })), meter(b.usage.devices, b.limits.devices)),
    h('div', {}, h('div', {}, t('Links: {used} of {limit}', { used: b.usage.links, limit: fmtLimit(b.limits.links) })), meter(b.usage.links, b.limits.links)),
  )
  const children = [
    h('h2', {}, t('Subscription')),
    h(
      'p',
      {},
      `${t('Plan')} `,
      h('b', {}, current?.name ?? b.tier),
      ' ',
      h('span', { class: `pill ${b.status === 'active' || b.status === 'trialing' ? 'ok' : b.status === 'past_due' ? 'warn' : ''}` }, statusText),
      b.renewsAt ? h('span', { class: 'meta' }, ` · ${t('renews on {date}', { date: fmtDate(b.renewsAt) })}`) : null,
    ),
    usage,
  ]
  if (!b.hosted) {
    children.push(h('p', { class: 'hint' }, t('This server is self-hosted and does not offer subscriptions – there are no limits.')))
  } else {
    if (b.status !== 'none' && b.status !== 'canceled') {
      const portal = action(t('Manage or cancel subscription'), async () => {
        const r = await api('POST', '/v1/billing/portal', {})
        location.assign(r.url)
      }, { class: 'secondary' })
      children.push(h('div', { class: 'row' }, portal.btn, portal.out))
    }
    if (b.provider === 'mock') children.push(h('p', { class: 'hint' }, t('Test mode: payments go through a mock provider, no money is charged.')))
    const plans = h('div', { class: 'plans' })
    for (const p of b.plans) {
      const isCurrent = p.tier === b.tier
      const price = p.priceMonthly === null ? t('on request') : p.priceMonthly === 0 ? t('free') : t('{price} / month', { price: money(p.priceMonthly, p.currency) })
      const box = h(
        'div',
        { class: isCurrent ? 'plan current' : 'plan' },
        h('b', {}, p.name),
        h('span', { class: 'price' }, price),
        p.priceYearly ? h('span', { class: 'meta' }, t('or {price} / year', { price: money(p.priceYearly, p.currency) })) : null,
        h(
          'ul',
          {},
          h('li', {}, t('Storage: {value}', { value: fmtBytes(p.limits.storageBytes) })),
          h('li', {}, t('Devices: {value}', { value: fmtLimit(p.limits.devices) })),
          h('li', {}, t('Links: {value}', { value: fmtLimit(p.limits.links) })),
          p.limits.orgs ? h('li', {}, p.limits.seats ? t('Organizations up to {seats} seats', { seats: p.limits.seats }) : t('Organizations')) : null,
        ),
      )
      if (isCurrent) box.append(h('span', { class: 'pill ok' }, t('subscribed')))
      else if (p.tier !== 'free' && p.priceMonthly !== null) {
        const buy = (interval) =>
          action(interval === 'year' ? t('Yearly') : t('Monthly'), async () => {
            const r = await api('POST', '/v1/billing/checkout', { tier: p.tier, interval })
            location.assign(r.url)
          }, { class: interval === 'year' ? 'secondary' : undefined })
        const m = buy('month')
        const y = p.priceYearly ? buy('year') : null
        box.append(h('div', { class: 'row' }, m.btn, y?.btn), m.out, y?.out)
      }
      plans.append(box)
    }
    children.push(h('h2', { class: 'or' }, t('Plans')), plans)
  }
  card.replaceChildren(...children)
  // Bar width without inline style (CSP style-src 'self'): via the CSSOM property
  for (const s of card.querySelectorAll('.meter > span')) s.style.width = `${s.dataset.pct}%`
}

async function sectionInvoices() {
  const card = h('section', { class: 'card', id: 'rechnungen' }, h('h2', {}, t('Invoices')), status(t('Loading …')))
  shell('rechnungen', card)
  let list
  try {
    const r = await api('GET', '/v1/billing/invoices')
    list = Array.isArray(r) ? r : []
  } catch (e) {
    if (e.status === 404) {
      card.replaceChildren(h('h2', {}, t('Invoices')), h('p', { class: 'meta' }, t('Invoices appear here once the payment integration provides them. Until then you can find them under “Manage or cancel subscription”.')))
      return
    }
    card.replaceChildren(h('h2', {}, t('Invoices')), status(e.message, true))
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
    h('h2', {}, t('Invoices')),
    list.length === 0
      ? h('p', { class: 'meta' }, t('No invoices yet.'))
      : h(
          'ul',
          { class: 'list' },
          ...list.map((i) => {
            const url = i.url ? safeUrl(i.url) : null
            return h(
              'li',
              {},
              h('span', { class: 'grow' }, `${fmtDate(i.createdAt)} · ${i.number ?? i.id}`),
              // InvoiceWire: amount in cents
              h('span', {}, typeof i.amount === 'number' ? money(i.amount / 100, i.currency) : ''),
              h('span', { class: `pill ${i.status === 'paid' ? 'ok' : ''}` }, INVOICE_STATUS[i.status] ? t(INVOICE_STATUS[i.status]) : ''),
              url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, t('Invoice')) : null,
            )
          }),
        ),
  )
}

// English source texts; translated with t() where they are shown
const STATUS = { active: 'active', trialing: 'trial', past_due: 'payment due', canceled: 'canceled', none: 'no subscription' }
const INVOICE_STATUS = { paid: 'paid', open: 'open', failed: 'failed', void: 'void' }
const ROLE = { owner: 'Owner', admin: 'Admin', member: 'Member' }
const roleText = (role) => (ROLE[role] ? t(ROLE[role]) : role)

async function sectionOrgs() {
  const card = h('section', { class: 'card', id: 'organisation' }, h('h2', {}, t('Organization and seats')), status(t('Loading …')))
  shell('organisation', card)
  let orgs
  try {
    orgs = await api('GET', '/v1/orgs')
  } catch (e) {
    card.replaceChildren(h('h2', {}, t('Organization and seats')), status(e.message, true))
    return
  }
  const children = [
    h('h2', {}, t('Organization and seats')),
    h('p', { class: 'meta' }, t('Names of organizations and teams are encrypted and only readable in the app. Creating them and distributing keys happens in the app.')),
  ]
  if (orgs.length === 0) children.push(h('p', {}, t('You are not in any organization.')))
  for (const o of orgs) {
    let d
    try {
      d = await api('GET', `/v1/orgs/${encodeURIComponent(o.id)}`)
    } catch (e) {
      children.push(status(e.message, true))
      continue
    }
    const seats = d.seats.limit === null ? t('{used} seats taken', { used: d.seats.used }) : t('{used} of {limit} seats taken', { used: d.seats.used, limit: d.seats.limit })
    const box = h(
      'div',
      { class: 'card' },
      h('div', { class: 'row' }, h('b', { class: 'grow' }, `${t('Organization')} `, h('span', { class: 'mono' }, o.id.slice(0, 8))), h('span', { class: 'pill' }, roleText(o.role)), h('span', { class: 'pill' }, o.tier)),
      h('p', { class: 'meta' }, seats),
      h('ul', { class: 'list' }, ...d.members.filter((m) => m.email).map((m) => h('li', {}, h('span', { class: 'grow' }, m.email), h('span', { class: 'pill' }, roleText(m.role)), m.awaitingKeys ? h('span', { class: 'pill warn' }, t('waiting for keys')) : null))),
    )
    if (d.invites.length) {
      box.append(h('p', { class: 'meta' }, t('Pending invitations')), h('ul', { class: 'list' }, ...d.invites.map((i) => h('li', {}, h('span', { class: 'grow' }, i.email), h('span', { class: 'meta' }, t('until {date}', { date: fmtDate(i.expiresAt) }))))))
    }
    if (o.role === 'owner' || o.role === 'admin') {
      const email = h('input', { type: 'email', required: true, placeholder: 'name@example.org', 'aria-label': t('Email address for the invitation') })
      const send = h('button', { type: 'submit' }, t('Invite'))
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
  const card = h('section', { class: 'card', id: 'passkeys' }, h('h2', {}, 'Passkeys'), status(t('Loading …')))
  shell('passkeys', card)
  let list
  try {
    list = await api('GET', '/v1/web/passkeys')
  } catch (e) {
    card.replaceChildren(h('h2', {}, 'Passkeys'), status(e.message, true))
    return
  }
  const add = action(t('Add passkey'), async () => {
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
    if (!cred) throw new Error(t('Canceled'))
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
  const name = h('input', { type: 'text', maxlength: 60, placeholder: t('Name, e.g. “MacBook”'), 'aria-label': t('Passkey name') })
  card.replaceChildren(
    h('h2', {}, 'Passkeys'),
    h('p', { class: 'meta' }, t('With a passkey you sign in here without email – using your fingerprint, face or device PIN.')),
    list.length === 0
      ? h('p', {}, t('No passkey yet.'))
      : h(
          'ul',
          { class: 'list' },
          ...list.map((p) => {
            const del = action(t('Remove'), async () => {
              await api('DELETE', `/v1/web/passkeys/${encodeURIComponent(p.id)}`)
              void sectionPasskeys()
            }, { class: 'secondary' })
            return h('li', {}, h('span', { class: 'grow' }, p.name), h('span', { class: 'meta' }, `${t('created {date}', { date: fmtDate(p.createdAt) })} · ${p.lastUsedAt ? t('last used {date}', { date: fmtDate(p.lastUsedAt) }) : t('not used yet')}`), del.btn, del.out)
          }),
        ),
    !session.passkeys
      ? h('p', { class: 'hint' }, t('Passkeys require PUBLIC_URL in the server configuration.'))
      : hasPasskeys()
        ? h('div', { class: 'form' }, name, h('div', { class: 'row' }, add.btn, add.out))
        : h('p', { class: 'hint' }, t('This browser does not support passkeys.')),
  )
}

function sectionExport() {
  shell(
    'export',
    h(
      'section',
      { class: 'card', id: 'export' },
      h('h2', {}, t('Export data')),
      h('p', {}, t('Downloads everything the server stores for your account as a ZIP: account, devices, spaces, objects, all entries and files.')),
      h(
        'p',
        { class: 'hint' },
        t('To be honest: content is stored on the server only in encrypted form. The export therefore contains ciphertext – it only becomes readable with your keys. The app creates a plain-text export.'),
      ),
      h('a', { class: 'button', href: '/v1/web/account/export', download: '' }, t('Download ZIP')),
    ),
  )
}

async function sectionDelete() {
  const card = h('section', { class: 'card danger', id: 'loeschen' }, h('h2', {}, t('Delete account')), status(t('Loading …')))
  shell('loeschen', card)
  let p
  try {
    p = await api('GET', '/v1/web/account/deletion')
  } catch (e) {
    card.replaceChildren(h('h2', {}, t('Delete account')), status(e.message, true))
    return
  }
  const grace = p.graceDays > 0
  const children = [
    h('h2', {}, t('Delete account')),
    h(
      'p',
      {},
      grace
        ? t('Deletes your account and all server data after a grace period of {days}: ', { days: tn(p.graceDays, '{count} day', '{count} days') })
        : t('Deletes your account and all server data immediately: '),
      `${[
        tn(p.deleteSpaces, '{count} own space with its entries and files', '{count} own spaces with their entries and files'),
        tn(p.devices, '{count} device', '{count} devices'),
        p.passkeys ? tn(p.passkeys, '{count} passkey', '{count} passkeys') : null,
        t('all sessions and links'),
      ]
        .filter(Boolean)
        .join(', ')}. `,
      p.leaveSpaces ? tn(p.leaveSpaces, 'You leave {count} shared space – the others keep it. ', 'You leave {count} shared spaces – the others keep them. ') : '',
      p.deleteOrgs ? tn(p.deleteOrgs, '{count} organization without other members is deleted too. ', '{count} organizations without other members are deleted too. ') : '',
    ),
    grace
      ? h(
          'p',
          { class: 'hint' },
          t('Until then the account is locked – the app no longer syncs. You will get an email with the date. You can undo this here on the account pages until then (sign in with an email link or passkey).'),
        )
      : null,
    h('p', { class: 'meta' }, t('Project and organization names are encrypted – so only an ID is shown here. The data on your devices stays untouched. Server backups rotate; the account disappears from them once their retention period ends.')),
  ]
  if (p.blockers.length) {
    children.push(
      h('p', { class: 'status error' }, t('To do first:')),
      h(
        'ul',
        { class: 'list' },
        ...p.blockers.map((b) =>
          h(
            'li',
            {},
            b.kind === 'subscription'
              ? t('Cancel the active subscription (under “Subscription” → “Manage or cancel subscription”).')
              : b.kind === 'org'
                ? tn(
                    b.others,
                    'Organization (ID {id}…): you are the only owner, and there is {count} other member. Hand over ownership in the app under Settings → Organization.',
                    'Organization (ID {id}…): you are the only owner, and there are {count} other members. Hand over ownership in the app under Settings → Organization.',
                    { id: b.id.slice(0, 8) },
                  )
                : tn(
                    b.others,
                    'Shared project (ID {id}…): you are the only owner, and there is {count} other member. Hand it over in the app in the share dialog or remove the members.',
                    'Shared project (ID {id}…): you are the only owner, and there are {count} other members. Hand it over in the app in the share dialog or remove the members.',
                    { id: b.id.slice(0, 8) },
                  ),
          ),
        ),
      ),
    )
  } else if (Date.parse(p.freshUntil) < Date.now()) {
    const again = action(t('Sign out and sign in again'), async () => {
      await api('POST', '/v1/web/auth/logout', {})
      loginView(t('Please sign in again to delete your account.'))
    }, { class: 'secondary' })
    children.push(h('p', { class: 'hint' }, t('For security, your sign-in must be less than 30 minutes old.')), again.btn)
  } else {
    const confirm = h('input', { type: 'email', id: 'confirm', autocomplete: 'off', required: true })
    const del = h('button', { type: 'submit', class: 'danger' }, grace ? t('Schedule account for deletion') : t('Delete account permanently'))
    const out = h('p', { class: 'status' })
    const form = h('form', { class: 'form' }, h('label', { for: 'confirm' }, t('Type “{email}” to confirm', { email: p.email })), confirm, del, out)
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
        who.textContent = t('Account')
        app.replaceChildren(h('section', { class: 'notice' }, h('h1', {}, t('Account deleted')), h('p', {}, t('Your account and the server data have been deleted. You can close this window.'))))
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
  who.textContent = t('Signed in')
  render()
}

async function boot() {
  // Sign-in link (email or hand-off from the app): the secret is behind "#", removed from the address immediately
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
