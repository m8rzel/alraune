// Verbindung der Seitenleiste/des Popups zum Hintergrund (background.js).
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
    // Hintergrund wurde neu gestartet: wieder verbinden
    port.onDisconnect.addListener(() => setTimeout(open, 500))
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

/** Kleines Element bauen. Texte immer über textContent – Inhalte kommen aus Webseiten und Threads. */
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

export function logo() {
  const pic = el('picture', { class: 'logo' })
  pic.append(el('source', { srcset: 'icons/k1-dark.svg', media: '(prefers-color-scheme: dark)' }), el('img', { src: 'icons/k1.svg', alt: '' }))
  return pic
}
