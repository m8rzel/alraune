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
export const SCRIPT_FRAME_SRC = '/l/assets/frame.html?v=2'

/**
 * While playing a design (like src/main/hub/design-play.ts in the app): links to other boards (boards/<id>.html,
 * <id>.html, #board-<id>) and the player's keys are reported to the embedding window instead of leaving the frame.
 */
const PLAY_SCRIPT = `(function(){
function id(h){var m=/^#board-([a-z0-9][a-z0-9-]{0,63})$/.exec(h)||/^(?:\\.{0,2}\\/)*(?:boards\\/)?([a-z0-9][a-z0-9-]{0,63})\\.html(?:[?#].*)?$/.exec(h);return m&&m[1]}
document.addEventListener('click',function(e){
  if(e.defaultPrevented||e.button!==0)return;
  var a=e.target&&e.target.closest?e.target.closest('a[href]'):null,b=a&&id(a.getAttribute('href')||'');
  if(!b)return;e.preventDefault();window.parent.postMessage({__ls:1,type:'play-go',board:b},'*')},true);
document.addEventListener('keydown',function(e){var t=e.target;
  if(e.key!=='Escape'&&t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;
  if(['Escape','ArrowLeft','ArrowRight','PageUp','PageDown'].indexOf(e.key)>=0)window.parent.postMessage({__ls:1,type:'play-key',key:e.key},'*')},true);
})()`

export function withPlayLinks(html) {
  const tag = `<script>${PLAY_SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}

const blobs = new WeakMap()
/**
 * Files of the link for the frames: everything except code and stylesheets (frame-vfs.js rewrites those) as a Blob. A
 * design shows many boards at once – a Blob is passed on by reference, base64 text would be copied into every frame.
 */
export function frameFiles(files) {
  if (blobs.has(files)) return blobs.get(files)
  const out = {}
  for (const [p, f] of Object.entries(files)) {
    if (/\.(m?js|cjs|css)$/i.test(p) || /javascript|^text\/css/i.test(f.t)) {
      out[p] = f
      continue
    }
    try {
      const bin = atob(f.d)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      out[p] = { t: f.t, b: new Blob([bytes], { type: f.t || 'application/octet-stream' }) }
    } catch {
      /* broken file: left out, the page runs without it */
    }
  }
  blobs.set(files, out)
  return out
}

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
    const msg = { type: 'alraune-page', html: extra.play ? withPlayLinks(html) : html }
    if (extra.files && typeof extra.files === 'object') {
      msg.files = frameFiles(extra.files)
      msg.path = typeof extra.path === 'string' ? extra.path : 'index.html'
    }
    f.contentWindow.postMessage(msg, '*')
  }
  win.addEventListener('message', onMessage)
  f.setAttribute('src', SCRIPT_FRAME_SRC)
  return f
}
