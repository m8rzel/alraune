// Watching while an agent works in the browser: a visible Alraune cursor that glides to the target before clicks and typing
// and briefly presses in on a click, its name tag ("typing …") and a slim status bar ("Alraune is controlling
// this tab"). Nothing more is drawn, in particular no frame around the target element.
// Without Electron, testable. The scripts run like the snapshot scripts in the isolated world (snapshot.ts) and find
// elements via the same ref table (window.__leitstand).
//
// The overlay hangs in a closed shadow root on its own element <alraune-overlay> at the end of
// <html>, with pointer-events: none and the highest z-index – it intercepts no clicks and doesn't disturb the page.
// Known limit: the page can see the host element itself in the DOM (e.g. via querySelector or
// MutationObserver), just not look inside. That is accepted: it only reveals that Alraune is currently in control.
// browser_snapshot leaves out the host element; for the agent's screenshots it is hidden beforehand.
import { MARK_HALO_WIDTH, MARK_INK_WIDTH, MARK_OVER_INK, MARK_PATHS, MARK_VIEWBOX, PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

/** Marker of the overlay scripts (for substitute drivers in tests). */
export const OVERLAY_MARKER = '__alrauneOverlay'
export const OVERLAY_TAG = 'alraune-overlay'
/** Duration of the cursor movement: between MIN and MAX depending on distance, so the user can follow. */
export const CURSOR_MOVE_MIN_MS = 250
export const CURSOR_MOVE_MAX_MS = 600
const CURSOR_MS_PER_PX = 0.45
/** After this much idle time the name tag fades out halfway. */
export const PILL_IDLE_MS = 2_000

/** Movement duration for a distance in pixels (the same formula is in the page script). */
export function cursorMoveMs(distance: number): number {
  return Math.round(Math.min(CURSOR_MOVE_MAX_MS, Math.max(CURSOR_MOVE_MIN_MS, CURSOR_MOVE_MIN_MS + distance * CURSOR_MS_PER_PX)))
}

export type OverlayStep =
  | { action: 'open' }
  | { action: 'snapshot' }
  | { action: 'click'; label: string }
  | { action: 'type'; label: string }
  | { action: 'select'; label: string }
  | { action: 'screenshot' }
  | { action: 'back' }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Short text for the status bar. `label` already comes in quotes (as in service.ts) or as a ref. */
export function overlayStepText(step: OverlayStep): string {
  switch (step.action) {
    case 'open':
      return t('Opening the page')
    case 'snapshot':
      return t('Reading the page')
    case 'click':
      return t('Clicking {target}', { target: clip(step.label, 70) })
    case 'type':
      return t('Typing into {target}', { target: clip(step.label, 70) })
    case 'select':
      return t('Selecting in {target}', { target: clip(step.label, 70) })
    case 'screenshot':
      return t('Taking a screenshot')
    case 'back':
      return t('Going back')
  }
}

/** Header line of the status bar. */
export function overlayTitle(who: string | null): string {
  return who ? t('{product} is controlling this tab – {who}', { product: PRODUCT_NAME, who: clip(who, 60) }) : t('{product} is controlling this tab', { product: PRODUCT_NAME })
}

/** What the cursor is about to do: click (pulse), typing ("typing …") or selection. */
export type OverlayPointMode = 'click' | 'type' | 'select'

export type OverlayCommand =
  /** Set the status bar (create the overlay if missing – e.g. after a navigation). */
  | { op: 'status'; title: string; step: string }
  /** Let the cursor glide to the element; resolves after the movement. */
  | { op: 'point'; title: string; step: string; ref: string; animate: boolean; mode?: OverlayPointMode }
  /** Click: the arrow briefly presses in (no rings, no circle around the cursor). */
  | { op: 'pulse' }
  /** Hide for the agent's screenshot and show again afterwards. */
  | { op: 'hide' }
  | { op: 'show' }
  /** Remove entirely (setting off). */
  | { op: 'remove' }

/** Mark K1 as inline SVG (mask for the gaps, like BrandMark in the renderer), color via currentColor. */
function markSvg(id: string, size: number): string {
  const [loop, ...over] = MARK_PATHS
  const p = (d: string, extra: string) => `<path d="${d}" fill="none" stroke-linejoin="round" ${extra}/>`
  return (
    `<svg class="mark" viewBox="${MARK_VIEWBOX}" width="${size}" height="${size}" aria-hidden="true">` +
    `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120"><rect width="120" height="120" fill="#fff"/>` +
    over.map((d) => p(d, `stroke="#000" stroke-width="${MARK_HALO_WIDTH}" stroke-linecap="butt"`)).join('') +
    `</mask>` +
    p(loop, `stroke="currentColor" stroke-width="${MARK_INK_WIDTH}" mask="url(#${id})"`) +
    MARK_OVER_INK.map((d) => p(d, `stroke="currentColor" stroke-width="${MARK_INK_WIDTH}" stroke-linecap="butt"`)).join('') +
    `</svg>`
  )
}

/** Tip of the arrow in the SVG (hotspot): that's where the cursor points. */
export const TIP_X = 5
export const TIP_Y = 4

// Custom arrow without a shaft (like multiplayer cursors): signal blue with a slight gradient, white border with rounded corners
// (paint-order: border below the fill, visible ~1.7 px), soft shadow. As SVG it is sharp on Retina.
const CURSOR_SVG =
  '<svg class="arrow-svg" viewBox="0 0 32 32" width="32" height="32" xmlns="http://www.w3.org/2000/svg">' +
  '<defs><linearGradient id="alr-fill" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6280FF"/><stop offset="1" stop-color="#2F4FF0"/></linearGradient></defs>' +
  `<path d="M${TIP_X} ${TIP_Y} L26 13.6 L15.6 16 L12.1 26.4 Z" fill="url(#alr-fill)" stroke="#fff" stroke-width="3.4" stroke-linejoin="round" paint-order="stroke"/>` +
  '</svg>'

const FONT = `"Inter", "Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`

const CSS = `
:host { all: initial; }
.bar { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); display: flex; align-items: center; gap: 9px;
  max-width: min(720px, calc(100vw - 28px)); padding: 6px 15px 6px 6px; border-radius: 999px;
  background: rgba(22,24,30,.86); -webkit-backdrop-filter: blur(16px) saturate(160%); backdrop-filter: blur(16px) saturate(160%);
  border: 1px solid rgba(255,255,255,.10); color: #fff; font: 500 12.5px/1.3 ${FONT}; letter-spacing: -.005em;
  box-shadow: 0 10px 30px rgba(0,0,0,.24), 0 1px 2px rgba(0,0,0,.2), inset 0 1px 0 rgba(255,255,255,.07); white-space: nowrap; }
.badge { position: relative; flex: none; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; color: #fff;
  background: linear-gradient(135deg, #6280FF, #2F4FF0); box-shadow: 0 0 0 0 rgba(62,99,255,.5); animation: breathe 2s ease-in-out infinite; }
.badge .mark { width: 15px; height: 15px; }
.title { opacity: .66; overflow: hidden; text-overflow: ellipsis; }
.step { overflow: hidden; text-overflow: ellipsis; }
.sep { opacity: .35; }

.cursor { position: fixed; left: 0; top: 0; transform: translate3d(-200px, -200px, 0); opacity: 0; transition: opacity .25s ease;
  will-change: transform; }
.cursor.shown { opacity: 1; }
.tilt { position: absolute; left: 0; top: 0; transform-origin: ${TIP_X}px ${TIP_Y}px; transition: transform .22s cubic-bezier(.2,.8,.2,1); }
.arrow { transform-origin: ${TIP_X}px ${TIP_Y}px;
  filter: drop-shadow(0 2px 3px rgba(10,14,40,.32)) drop-shadow(0 0 .6px rgba(10,14,40,.45)); }
.arrow-svg { display: block; }
.arrow.press { animation: press .26s cubic-bezier(.3,.7,.4,1); }
.pill { position: absolute; left: 23px; top: 25px; display: flex; align-items: center; gap: 5px; padding: 3px 9px 3px 5px;
  border-radius: 999px; background: linear-gradient(135deg, #5878FF, #3352F5); color: #fff; font: 600 11.5px/16px ${FONT};
  letter-spacing: .005em; white-space: nowrap; border: 1px solid rgba(255,255,255,.9);
  box-shadow: 0 3px 10px rgba(10,14,40,.28), 0 0 0 .5px rgba(10,14,40,.25);
  transition: opacity .45s ease, transform .3s cubic-bezier(.2,.8,.2,1); transform-origin: 0 0; }
.pill .mark { width: 13px; height: 13px; flex: none; }
.pill.idle { opacity: .45; transform: scale(.96); }
.pill.flip { left: auto; right: calc(100% - ${TIP_X}px + 14px); transform-origin: 100% 0; }
.pill .dots { display: none; }
.pill.typing .dots { display: inline-flex; gap: 2px; margin-left: 1px; }
.dots i { width: 3px; height: 3px; border-radius: 50%; background: #fff; animation: dot 1s ease-in-out infinite; }
.dots i:nth-child(2) { animation-delay: .15s; } .dots i:nth-child(3) { animation-delay: .3s; }
.pill .kbd { display: none; width: 13px; height: 13px; flex: none; }
.pill.typing .kbd { display: block; } .pill.typing .mark { display: none; }

@keyframes press { 0% { transform: scale(1); } 40% { transform: scale(.88); } 100% { transform: scale(1); } }
@keyframes breathe { 50% { box-shadow: 0 0 0 5px rgba(62,99,255,0); } 0%, 100% { box-shadow: 0 0 0 0 rgba(62,99,255,.45); } }
@keyframes dot { 0%, 100% { opacity: .35; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-1.5px); } }
@media (prefers-reduced-motion: reduce) {
  .tilt, .pill { transition: opacity .2s ease; }
  .arrow.press, .badge, .dots i { animation: none; }
}
`

const KEYBOARD_SVG =
  '<svg class="kbd" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="4" width="13" height="8.5" rx="2" fill="none" stroke="#fff" stroke-width="1.4"/>' +
  '<path d="M4.3 7h.01M6.8 7h.01M9.3 7h.01M11.8 7h.01M5.5 9.7h5" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>'

const OVERLAY_HTML =
  '<div class="cursor"><div class="tilt"><div class="arrow">' + CURSOR_SVG + '</div>' +
  `<div class="pill">${markSvg('alr-k1-pill', 13)}${KEYBOARD_SVG}<span class="name"></span><span class="dots"><i></i><i></i><i></i></span></div></div></div>` +
  `<div class="bar"><span class="badge">${markSvg('alr-k1-bar', 15)}</span><span class="title"></span><span class="sep">·</span><span class="step"></span></div>`

/** Script for the isolated world. Returns a promise (for 'point' after the movement), never an error. */
export function buildOverlayScript(cmd: OverlayCommand): string {
  // Setup (CSS + markup, ~20 KB) only for commands that create the overlay; the others need an existing one
  const markup = cmd.op === 'status' || cmd.op === 'point' ? '<style>' + CSS + '</style>' + OVERLAY_HTML : ''
  return `(async () => { const ${OVERLAY_MARKER} = true;
  try {
  const cmd = ${JSON.stringify(cmd)};
  const S = window.__leitstand || (window.__leitstand = { next: 1, byRef: new Map(), byEl: new WeakMap() });
  const TAG = ${JSON.stringify(OVERLAY_TAG)};
  const NAME = ${JSON.stringify(PRODUCT_NAME)};
  const TYPING = ${JSON.stringify(t('typing'))}, SELECTING = ${JSON.stringify(t('selecting'))};
  const TX = ${TIP_X}, TY = ${TIP_Y};
  const raf2 = () => Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise((r) => setTimeout(r, 120))]);
  const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  let o = S.overlay;
  const purge = () => document.querySelectorAll(TAG).forEach((h) => h.remove());
  if (cmd.op === 'remove') { if (o && o.host) { clearTimeout(o.idle); o.host.remove(); } purge(); S.overlay = null; return true; }
  // Tab was already open before an Alraune update: discard the old overlay (with frame) and rebuild it
  if (o && o.root && o.root.querySelector('.frame')) { clearTimeout(o.idle); o.host.remove(); o = S.overlay = null; }
  if (!o || !o.host || !o.host.isConnected) {
    if (cmd.op === 'hide' || cmd.op === 'show' || cmd.op === 'pulse') return false;
    if (!document.documentElement) return false;
    if (!o) purge(); // never two overlays in one page
    const host = (o && o.host) || document.createElement(TAG);
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; pointer-events: none !important; z-index: 2147483647 !important; display: block !important;';
    const root = (o && o.root) || host.attachShadow({ mode: 'closed' });
    if (!o) {
      root.innerHTML = ${JSON.stringify(markup)};
      root.querySelector('.name').textContent = NAME;
    }
    document.documentElement.appendChild(host);
    const first = !o;
    // "target", not "el": scroll listeners of older versions read S.overlay.el and would otherwise fail without .frame
    o = S.overlay = { host, root, x: o ? o.x : null, y: o ? o.y : null, target: o ? o.target : null, anim: o ? o.anim : 0, idle: o ? o.idle : 0, moving: false };
    if (first) {
      // Window narrower (e.g. side panel opened) or page scrolled: the cursor moves with the element
      const follow = () => {
        const ov = S.overlay;
        const t = ov && ov.target ? ov.target.deref() : null;
        if (!t || !t.isConnected) return;
        const b = t.getBoundingClientRect();
        if (ov.moving) return; // own movement is running (also: scroll from scrollIntoView), it ends at the target
        ov.anim++; // ruhender Cursor: ohne Gleiten mitwandern
        ov.x = Math.round(b.left + Math.min(b.width / 2, Math.max(12, b.width * 0.3))); ov.y = Math.round(b.top + b.height / 2);
        place(ov, ov.x, ov.y);
      };
      addEventListener('resize', follow, { passive: true });
      addEventListener('scroll', follow, { passive: true, capture: true });
    }
  }
  function place(ov, x, y) {
    ov.root.querySelector('.cursor').style.transform = 'translate3d(' + (x - TX).toFixed(1) + 'px,' + (y - TY).toFixed(1) + 'px,0)';
    // Keep the label inside the window: close to the right edge, put it left of the arrow
    ov.root.querySelector('.pill').classList.toggle('flip', x > innerWidth - 150);
  }
  const q = (s) => o.root.querySelector(s);
  // Name label: fully visible while moving, half faded after ${PILL_IDLE_MS} ms of rest (the typing state ends then too)
  const wake = () => {
    const pill = q('.pill');
    pill.classList.remove('idle');
    clearTimeout(o.idle);
    o.idle = setTimeout(() => { pill.classList.add('idle'); setMode(null); }, ${PILL_IDLE_MS});
  };
  const setMode = (mode) => {
    const pill = q('.pill'), name = q('.name');
    pill.classList.toggle('typing', mode === 'type');
    name.textContent = mode === 'type' ? TYPING : mode === 'select' ? SELECTING : NAME;
  };
  if (cmd.op === 'hide') { o.host.style.setProperty('display', 'none', 'important'); await raf2(); return true; }
  if (cmd.op === 'show') { o.host.style.setProperty('display', 'block', 'important'); return true; }
  if (cmd.op === 'pulse') {
    if (o.x === null) return false;
    const arrow = q('.arrow');
    arrow.classList.remove('press'); void arrow.offsetWidth; arrow.classList.add('press');
    wake();
    return true;
  }
  q('.title').textContent = cmd.title;
  q('.step').textContent = cmd.step;
  if (cmd.op === 'status') { o.target = null; setMode(null); return true; }
  // point
  const ref = S.byRef && S.byRef.get(cmd.ref);
  const el = ref && ref.deref ? ref.deref() : null;
  if (!el || !el.isConnected) { o.target = null; return false; }
  o.target = new WeakRef(el);
  let r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    r = el.getBoundingClientRect();
  }
  setMode(cmd.mode || null);
  const tx = Math.round(r.left + Math.min(r.width / 2, Math.max(12, r.width * 0.3)));
  const ty = Math.round(r.top + r.height / 2);
  const cur = q('.cursor'), tilt = q('.tilt');
  if (o.x === null) {
    // first appearance: fly in from the bottom edge (status bar)
    o.x = Math.round(innerWidth / 2); o.y = innerHeight - 40;
    place(o, o.x, o.y);
    void cur.offsetWidth;
  }
  cur.classList.add('shown');
  wake();
  const fx = o.x, fy = o.y;
  const dist = Math.hypot(tx - fx, ty - fy);
  const token = ++o.anim;
  const finish = () => { place(o, tx, ty); o.x = tx; o.y = ty; o.moving = false; tilt.style.transform = 'rotate(0deg)'; };
  if (!cmd.animate || reduced() || dist < 2 || document.hidden) { finish(); return true; }
  const ms = Math.round(Math.min(${CURSOR_MOVE_MAX_MS}, Math.max(${CURSOR_MOVE_MIN_MS}, ${CURSOR_MOVE_MIN_MS} + dist * ${CURSOR_MS_PER_PX})));
  // slight arc: control point beside the path, curved upwards
  const nx = -(ty - fy) / dist, ny = (tx - fx) / dist;
  let bend = Math.min(80, dist * 0.16);
  if (ny > 0) bend = -bend;
  const cx = (fx + tx) / 2 + nx * bend, cy = (fy + ty) / 2 + ny * bend;
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  o.moving = true;
  await new Promise((resolve) => {
    const t0 = performance.now();
    let px = fx;
    const step = (now) => {
      if (o.anim !== token) { tilt.style.transform = 'rotate(0deg)'; return resolve(); }
      const t = Math.min(1, (now - t0) / ms), e = ease(t), u = 1 - e;
      const x = u * u * fx + 2 * u * e * cx + e * e * tx, y = u * u * fy + 2 * u * e * cy + e * e * ty;
      // tilt in the direction of movement, straightens towards the end
      const deg = Math.max(-13, Math.min(13, (x - px) * 0.9)) * (1 - t);
      px = x;
      tilt.style.transform = 'rotate(' + deg.toFixed(2) + 'deg)';
      place(o, x, y);
      if (t < 1) requestAnimationFrame(step); else { finish(); resolve(); }
    };
    requestAnimationFrame(step);
    // background tab without rendering: don't get stuck
    setTimeout(() => { if (o.anim === token) finish(); resolve(); }, ms + 150);
  });
  await new Promise((res) => setTimeout(res, 40));
  return true;
  } catch (e) { return false; }
})()`
}
