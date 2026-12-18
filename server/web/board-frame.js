// Board-HTML aus einem Lese-Link sicher zeigen. Das HTML stammt von wem auch immer den Link angelegt hat – es darf im
// Origin des Servers nichts ausführen. Deshalb nur in <iframe sandbox> mit LEERER Liste: keine Skripte (kein
// allow-scripts), eigener undurchsichtiger Origin (kein allow-same-origin), keine Formulare, Pop-ups, Navigation nach
// oben. Inhalt per srcdoc (nichts wird nachgeladen); die CSP der Seite gilt im Rahmen zusätzlich (wird vererbt).
// Getestet: server/test/web-board-frame.test.ts (Attribute), tests/link-docs-e2e.test.ts (Chromium, Mutationsprobe).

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
