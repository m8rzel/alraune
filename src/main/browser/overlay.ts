// Zuschauen, während ein Agent im Browser arbeitet: ein sichtbarer Alraune-Cursor, der vor Klick und Tippen zum Ziel
// gleitet, ein Klick-Puls, ein Rahmen um das Ziel-Element und eine schmale Statusleiste („Alraune steuert diesen Tab“).
// Ohne Electron, testbar. Die Skripte laufen wie die Snapshot-Skripte in der isolierten Welt (snapshot.ts) und finden
// Elemente über dieselbe Ref-Tabelle (window.__leitstand).
//
// Das Overlay hängt in einem geschlossenen Shadow-Root an einem eigenen Element <alraune-overlay> am Ende von
// <html>, mit pointer-events: none und höchstem z-index – es fängt keine Klicks ab und stört die Seite nicht.
// Bekannte Grenze: Die Seite kann das Host-Element selbst im DOM sehen (z. B. per querySelector oder
// MutationObserver), nur nicht hineinschauen. Das ist hingenommen: Es verrät nur, dass Alraune gerade steuert.
// browser_snapshot lässt das Host-Element aus, für Bildschirmfotos des Agenten wird es vorher ausgeblendet.
import { PRODUCT_NAME } from '@shared/brand'

/** Erkennungszeichen der Overlay-Skripte (für Ersatz-Treiber in Tests). */
export const OVERLAY_MARKER = '__alrauneOverlay'
export const OVERLAY_TAG = 'alraune-overlay'
/** Dauer der Cursor-Bewegung, damit der Nutzer mitkommt. */
export const CURSOR_MOVE_MS = 420

export type OverlayStep =
  | { action: 'open' }
  | { action: 'snapshot' }
  | { action: 'click'; label: string }
  | { action: 'type'; label: string }
  | { action: 'select'; label: string }
  | { action: 'screenshot' }
  | { action: 'back' }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Kurzer Text für die Statusleiste. `label` kommt schon in Anführungszeichen (wie in service.ts) oder als ref. */
export function overlayStepText(step: OverlayStep): string {
  switch (step.action) {
    case 'open':
      return 'Öffnet die Seite'
    case 'snapshot':
      return 'Liest die Seite'
    case 'click':
      return `Klickt auf ${clip(step.label, 70)}`
    case 'type':
      return `Tippt in ${clip(step.label, 70)}`
    case 'select':
      return `Wählt in ${clip(step.label, 70)} aus`
    case 'screenshot':
      return 'Macht ein Bildschirmfoto'
    case 'back':
      return 'Geht zurück'
  }
}

/** Kopfzeile der Statusleiste. */
export function overlayTitle(who: string | null): string {
  return who ? `${PRODUCT_NAME} steuert diesen Tab – ${clip(who, 60)}` : `${PRODUCT_NAME} steuert diesen Tab`
}

export type OverlayCommand =
  /** Statusleiste setzen (Overlay anlegen, falls es fehlt – etwa nach einer Navigation). */
  | { op: 'status'; title: string; step: string }
  /** Cursor zum Element gleiten lassen, Rahmen setzen; löst nach der Bewegung auf. */
  | { op: 'point'; title: string; step: string; ref: string; animate: boolean }
  /** Klick-Puls an der Cursor-Position. */
  | { op: 'pulse' }
  /** Für das Bildschirmfoto des Agenten aus- und danach wieder einblenden. */
  | { op: 'hide' }
  | { op: 'show' }
  /** Ganz entfernen (Einstellung aus). */
  | { op: 'remove' }

// Signalblau der App; Cursor im Stil des Logos: runder Faden-Kopf mit Spitze.
const CSS = `
:host { all: initial; }
.bar { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px;
  max-width: min(720px, calc(100vw - 28px)); padding: 7px 14px 7px 10px; border-radius: 999px; background: rgba(17,19,26,.92);
  color: #fff; font: 500 12.5px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  box-shadow: 0 6px 24px rgba(0,0,0,.22); white-space: nowrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #3E63FF; box-shadow: 0 0 0 3px rgba(62,99,255,.35); flex: none;
  animation: breathe 1.6s ease-in-out infinite; }
.title { opacity: .72; overflow: hidden; text-overflow: ellipsis; }
.step { overflow: hidden; text-overflow: ellipsis; }
.sep { opacity: .4; }
.cursor { position: fixed; left: 0; top: 0; width: 26px; height: 30px; transform: translate(-100px, -100px);
  transition: transform ${CURSOR_MOVE_MS}ms cubic-bezier(.22,.8,.26,1); filter: drop-shadow(0 2px 4px rgba(0,0,0,.3)); }
.cursor.instant { transition: none; }
.ring { position: fixed; left: 0; top: 0; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%;
  border: 2px solid #3E63FF; opacity: 0; pointer-events: none; }
.ring.go { animation: pulse .55s ease-out; }
.frame { position: fixed; border: 2px solid #3E63FF; border-radius: 6px; background: rgba(62,99,255,.07);
  box-shadow: 0 0 0 4px rgba(62,99,255,.16); opacity: 0; transition: opacity .2s, left .25s, top .25s, width .25s, height .25s; }
.frame.on { opacity: 1; }
@keyframes pulse { 0% { opacity: .9; transform: scale(.4); } 100% { opacity: 0; transform: scale(1.6); } }
@keyframes breathe { 50% { box-shadow: 0 0 0 5px rgba(62,99,255,.12); } }
`

const CURSOR_SVG =
  '<svg viewBox="0 0 26 30" width="26" height="30" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M3 2 L3 24 L9 18.5 L13 27 L17 25.2 L13 16.8 L21 16.5 Z" fill="#3E63FF" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/>' +
  '</svg>'

/** Skript für die isolierte Welt. Liefert ein Promise (bei 'point' nach der Bewegung), nie einen Fehler. */
export function buildOverlayScript(cmd: OverlayCommand): string {
  return `(async () => { const ${OVERLAY_MARKER} = true;
  try {
  const cmd = ${JSON.stringify(cmd)};
  const S = window.__leitstand || (window.__leitstand = { next: 1, byRef: new Map(), byEl: new WeakMap() });
  const TAG = ${JSON.stringify(OVERLAY_TAG)};
  const raf2 = () => Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise((r) => setTimeout(r, 120))]);
  let o = S.overlay;
  if (cmd.op === 'remove') { if (o && o.host) o.host.remove(); S.overlay = null; return true; }
  if (!o || !o.host || !o.host.isConnected) {
    if (cmd.op === 'hide' || cmd.op === 'show' || cmd.op === 'pulse') return false;
    if (!document.documentElement) return false;
    const host = (o && o.host) || document.createElement(TAG);
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; pointer-events: none !important; z-index: 2147483647 !important; display: block !important;';
    const root = (o && o.root) || host.attachShadow({ mode: 'closed' });
    if (!o) {
      root.innerHTML = '<style>' + ${JSON.stringify(CSS)} + '</style>' +
        '<div class="frame"></div><div class="ring"></div><div class="cursor instant">' + ${JSON.stringify(CURSOR_SVG)} + '</div>' +
        '<div class="bar"><span class="dot"></span><span class="title"></span><span class="sep">·</span><span class="step"></span></div>';
    }
    document.documentElement.appendChild(host);
    const first = !o;
    o = S.overlay = { host, root, x: o ? o.x : null, y: o ? o.y : null, el: o ? o.el : null };
    if (first) {
      // Fenster schmaler (z. B. Seitenleiste geöffnet) oder Seite gescrollt: Rahmen und Cursor wandern mit
      const follow = () => {
        const ov = S.overlay;
        const t = ov && ov.el && ov.el.deref ? ov.el.deref() : null;
        if (!t || !t.isConnected) return;
        const fr = ov.root.querySelector('.frame');
        if (!fr.classList.contains('on')) return;
        const b = t.getBoundingClientRect();
        fr.style.transition = 'opacity .2s'; // ohne Gleiten: der Rahmen soll am Element kleben
        fr.style.left = (b.left - 3) + 'px'; fr.style.top = (b.top - 3) + 'px';
        fr.style.width = (b.width + 2) + 'px'; fr.style.height = (b.height + 2) + 'px';
        const c = ov.root.querySelector('.cursor');
        ov.x = Math.round(b.left + Math.min(b.width / 2, Math.max(12, b.width * 0.3))); ov.y = Math.round(b.top + b.height / 2);
        c.classList.add('instant');
        c.style.transform = 'translate(' + (ov.x - 3) + 'px,' + (ov.y - 2) + 'px)';
      };
      addEventListener('resize', follow, { passive: true });
      addEventListener('scroll', follow, { passive: true, capture: true });
    }
  }
  const q = (s) => o.root.querySelector(s);
  if (cmd.op === 'hide') { o.host.style.setProperty('display', 'none', 'important'); await raf2(); return true; }
  if (cmd.op === 'show') { o.host.style.setProperty('display', 'block', 'important'); return true; }
  if (cmd.op === 'pulse') {
    const ring = q('.ring');
    if (o.x === null) return false;
    ring.style.left = o.x + 'px'; ring.style.top = o.y + 'px';
    ring.classList.remove('go'); void ring.offsetWidth; ring.classList.add('go');
    return true;
  }
  q('.title').textContent = cmd.title;
  q('.step').textContent = cmd.step;
  const frame = q('.frame');
  if (cmd.op === 'status') { frame.classList.remove('on'); o.el = null; return true; }
  // point
  const ref = S.byRef && S.byRef.get(cmd.ref);
  const el = ref && ref.deref ? ref.deref() : null;
  if (!el || !el.isConnected) { frame.classList.remove('on'); o.el = null; return false; }
  o.el = new WeakRef(el);
  frame.style.transition = '';
  let r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    r = el.getBoundingClientRect();
  }
  frame.style.left = (r.left - 3) + 'px'; frame.style.top = (r.top - 3) + 'px';
  frame.style.width = (r.width + 2) + 'px'; frame.style.height = (r.height + 2) + 'px';
  frame.classList.add('on');
  const tx = Math.round(r.left + Math.min(r.width / 2, Math.max(12, r.width * 0.3)));
  const ty = Math.round(r.top + r.height / 2);
  const cur = q('.cursor');
  if (o.x === null) {
    // erster Auftritt: vom unteren Rand (Statusleiste) her einfliegen
    cur.classList.add('instant');
    cur.style.transform = 'translate(' + Math.round(innerWidth / 2) + 'px,' + (innerHeight - 40) + 'px)';
    void cur.offsetWidth;
  }
  if (cmd.animate) cur.classList.remove('instant'); else cur.classList.add('instant');
  cur.style.transform = 'translate(' + (tx - 3) + 'px,' + (ty - 2) + 'px)';
  o.x = tx; o.y = ty;
  if (cmd.animate) await new Promise((res) => setTimeout(res, ${CURSOR_MOVE_MS + 40}));
  return true;
  } catch (e) { return false; }
})()`
}
