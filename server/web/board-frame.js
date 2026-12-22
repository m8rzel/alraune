// Safely show board HTML from a read link. The HTML comes from whoever created the link – it must not execute
// anything in the server's origin. Therefore only in <iframe sandbox> with an EMPTY list: no scripts (no
// allow-scripts), its own opaque origin (no allow-same-origin), no forms, pop-ups, navigation to the
// top. Content via srcdoc (nothing is loaded afterwards); the page's CSP additionally applies in the frame (inherited).
// Tested: server/test/web-board-frame.test.ts (attributes), tests/link-docs-e2e.test.ts (Chromium, mutation probe).
// Exception with the link's "Run scripts" option: scriptFrame below (only allow-scripts, own frame page, libraries over the network as in the app).

/** Sandbox list of the board frames: intentionally empty */
export const BOARD_SANDBOX = ''

/**
 * Frame for a board. sandbox is set BEFORE the content (srcdoc) is assigned – the order does not matter as long as
 * the frame is not yet attached to the document, but this way it stays unambiguous in later refactorings too.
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
 * Sandbox list for pages with scripts (the link's "Run scripts" option): ONLY allow-scripts. Without
 * allow-same-origin the origin stays opaque – no access to the web view, its address (key in the
 * fragment), cookies or storage. Without allow-top-navigation, allow-popups, allow-forms, allow-modals.
 */
export const SCRIPT_SANDBOX = 'allow-scripts'
/** Frame page with its own CSP, libraries over the network as in the app (server/src/share-routes.ts FRAME_CSP) */
export const SCRIPT_FRAME_SRC = '/l/assets/frame.html'

/**
 * Frame for a page with scripts. The content is posted in via postMessage as soon as the frame page reports in – only
 * to exactly this window and only once. The frame's address carries neither link ID nor key.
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
    // Opaque origin: target '*' is required, the recipient is fixed via e.source
    // Files of the page (modules, images, models …) and its path in the version folder: frame-vfs.js in the frame wires them in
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
