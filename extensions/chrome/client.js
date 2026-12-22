// Connection of the side panel/popup to the background (background.js).

/** Static texts of the page (elements with a data-i18n message key) and its lang attribute from chrome.i18n. */
export function localizePage() {
  document.documentElement.lang = String(chrome.i18n.getMessage('@@ui_locale') || 'en').startsWith('de') ? 'de' : 'en'
  for (const n of document.querySelectorAll('[data-i18n]')) n.textContent = chrome.i18n.getMessage(n.dataset.i18n) || n.textContent
}

export function connectUi(onState) {
  let port = null
  let n = 0
  const waiting = new Map()
  const open = () => {
    port = chrome.runtime.connect({ name: 'ui' })
    port.onMessage.addListener((m) => {
      if (m.type === 'state') onState(m.state)
      else if (m.type === 'reply' && waiting.has(m.req)) {
        waiting.get(m.req)(m)
        waiting.delete(m.req)
      }
    })
    // Background was restarted: reconnect
    port.onDisconnect.addListener(() => {
      // do not leave open requests hanging (otherwise e.g. a stop button stays disabled)
      for (const done of waiting.values()) done({ ok: false, error: chrome.i18n.getMessage('extensionConnectionLost') })
      waiting.clear()
      setTimeout(open, 500)
    })
  }
  open()
  return {
    request(msg) {
      const req = String(++n)
      return new Promise((resolve) => {
        waiting.set(req, resolve)
        port.postMessage({ ...msg, req })
      })
    }
  }
}

/** Build a small element. Texts always via textContent – content comes from web pages and threads. */
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') e.className = v
    else if (k === 'text') e.textContent = v
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else e.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children) if (c) e.append(c)
  return e
}

/**
 * Toolbar icon matching the system (light: dark mark, dark: light mark). The background worker does not know the
 * color scheme; popup and side panel set it as soon as they are open, and on every change.
 */
export function syncToolbarIcon() {
  const mq = matchMedia('(prefers-color-scheme: dark)')
  const apply = () => {
    const v = mq.matches ? 'dark' : 'light'
    chrome.action.setIcon({ path: { 16: `icons/toolbar-${v}-16.png`, 32: `icons/toolbar-${v}-32.png`, 48: `icons/toolbar-${v}-48.png` } }).catch(() => {})
  }
  apply()
  mq.addEventListener('change', apply)
}

export function logo() {
  const pic = el('picture', { class: 'logo' })
  pic.append(el('source', { srcset: 'icons/k1-dark.svg', media: '(prefers-color-scheme: dark)' }), el('img', { src: 'icons/k1.svg', alt: '' }))
  return pic
}
