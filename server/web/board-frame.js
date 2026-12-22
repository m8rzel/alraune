// Board-HTML aus einem Lese-Link sicher zeigen. Das HTML stammt von wem auch immer den Link angelegt hat – es darf im
// Origin des Servers nichts ausführen. Deshalb nur in <iframe sandbox> mit LEERER Liste: keine Skripte (kein
// allow-scripts), eigener undurchsichtiger Origin (kein allow-same-origin), keine Formulare, Pop-ups, Navigation nach
// oben. Inhalt per srcdoc (nichts wird nachgeladen); die CSP der Seite gilt im Rahmen zusätzlich (wird vererbt).
// Getestet: server/test/web-board-frame.test.ts (Attribute), tests/link-docs-e2e.test.ts (Chromium, Mutationsprobe).
// Ausnahme mit Option „Skripte ausführen“ des Links: scriptFrame unten (nur allow-scripts, eigene Rahmenseite, Bibliotheken übers Netz wie in der App).

/** Sandbox-Liste der Board-Rahmen: absichtlich leer */
export const BOARD_SANDBOX = ''

/**
 * Rahmen für ein Board. sandbox wird gesetzt, BEVOR der Inhalt (srcdoc) zugewiesen wird – Reihenfolge ist egal, solange
 * der Rahmen noch nicht im Dokument hängt, so bleibt es aber auch beim späteren Umbau eindeutig.
 */
export function boardFrame(doc, html, title) {
  const f = doc.createElement('iframe')
  f.setAttribute('sandbox', BOARD_SANDBOX)
  f.setAttribute('referrerpolicy', 'no-referrer')
  f.setAttribute('title', title)
  f.setAttribute('tabindex', '-1')
  f.setAttribute('srcdoc', html)
  return f
}

/**
 * Sandbox-Liste für Seiten mit Skripten (Option „Skripte ausführen“ des Links): NUR allow-scripts. Ohne
 * allow-same-origin bleibt der Origin undurchsichtig – kein Zugriff auf die Web-Ansicht, ihre Adresse (Schlüssel im
 * Fragment), Cookies oder Speicher. Ohne allow-top-navigation, allow-popups, allow-forms, allow-modals.
 */
export const SCRIPT_SANDBOX = 'allow-scripts'
/** Rahmenseite mit eigener CSP, Bibliotheken übers Netz wie in der App (server/src/share-routes.ts FRAME_CSP) */
export const SCRIPT_FRAME_SRC = '/l/assets/frame.html'

/**
 * Rahmen für eine Seite mit Skripten. Der Inhalt geht per postMessage hinein, sobald die Rahmenseite sich meldet – nur
 * an genau dieses Fenster und nur einmal. Die Adresse des Rahmens trägt weder Link-ID noch Schlüssel.
 */
export function scriptFrame(doc, html, title, extra = {}) {
  const f = doc.createElement('iframe')
  f.setAttribute('sandbox', SCRIPT_SANDBOX)
  f.setAttribute('referrerpolicy', 'no-referrer')
  f.setAttribute('title', title)
  let sent = false
  const win = doc.defaultView
  const onMessage = (e) => {
    if (sent || e.source !== f.contentWindow || !e.data || e.data.type !== 'alraune-frame-ready') return
    sent = true
    win.removeEventListener('message', onMessage)
    // Undurchsichtiger Origin: Ziel '*' ist nötig, der Empfänger ist über e.source festgelegt
    // Dateien der Seite (Module, Bilder, Modelle …) und ihr Pfad im Versionsordner: frame-vfs.js im Rahmen bindet sie ein
    const msg = { type: 'alraune-page', html }
    if (extra.files && typeof extra.files === 'object') {
      msg.files = extra.files
      msg.path = typeof extra.path === 'string' ? extra.path : 'index.html'
    }
    f.contentWindow.postMessage(msg, '*')
  }
  win.addEventListener('message', onMessage)
  f.setAttribute('src', SCRIPT_FRAME_SRC)
  return f
}
