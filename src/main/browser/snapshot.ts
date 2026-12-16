// Seitenauszug für Threads: Skripte, die in einer isolierten Welt der Seite laufen, und die Aufbereitung als Text.
// Ohne Electron, testbar. Die Skripte sind Strings und werden per executeJavaScriptInIsolatedWorld ausgeführt:
// Sie sehen dasselbe DOM wie die Seite, aber die Seite sieht weder ihre Variablen noch die Ref-Tabelle.

export interface SnapshotElement {
  ref: string
  /** Rolle, z. B. link, button, textbox, checkbox, select. */
  role: string
  name: string
  tag: string
  type?: string
  href?: string
  value?: string
  checked?: boolean
  disabled?: boolean
  /** Passwort- oder Zahlungsfeld: hier wird nie getippt. */
  sensitive?: boolean
}

export interface RawSnapshot {
  url: string
  title: string
  text: string
  elements: SnapshotElement[]
  /** Mehr Elemente auf der Seite, als geliefert wurden. */
  moreElements: number
}

/** Ergebnis von "inspect" für ein Element (vor Klick/Tippen, um Rechte-Karten zu entscheiden). */
export interface ElementInfo {
  found: boolean
  tag?: string
  type?: string
  role?: string
  name?: string
  disabled?: boolean
  /** Passwort- oder Zahlungsfeld. */
  sensitive?: boolean
  /** Klick sendet ein Formular ab. */
  submits?: boolean
  /** Element liegt in einem Formular mit Passwortfeld (Anmeldung). */
  inLoginForm?: boolean
  editable?: boolean
  isSelect?: boolean
  href?: string
  /** Nach focus/type: liegt der Fokus (noch) auf dem Ziel? */
  focused?: boolean
  /** Nach type: Text per execCommand im selben Skript eingefügt. */
  inserted?: boolean
  error?: string
}

export const ISOLATED_WORLD_ID = 1999
export const MAX_ELEMENTS = 250
export const MAX_TEXT = 12000

// Gemeinsamer Kopf der Skripte: Zustand in der isolierten Welt, Hilfsfunktionen.
const PRELUDE = String.raw`
  const S = window.__leitstand || (window.__leitstand = { next: 1, byRef: new Map(), byEl: new WeakMap() });
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const SENSITIVE_AC = /^(cc-|current-password|new-password|one-time-code)/;
  const isSensitive = (el) => {
    const t = (el.getAttribute('type') || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).pop() || '';
    return t === 'password' || SENSITIVE_AC.test(ac);
  };
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const tag = el.tagName.toLowerCase();
    const t = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'hidden') return 'hidden';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return 'clickable';
  };
  const nameOf = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ');
      if (clean(t)) return clean(t);
    }
    if (el.labels && el.labels.length) {
      const t = clean(el.labels[0].innerText);
      if (t) return t;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && ['button', 'submit', 'reset'].includes((el.type || '').toLowerCase())) return clean(el.value);
    const inner = tag === 'select' || tag === 'textarea' ? '' : clean(el.innerText);
    if (inner) return inner;
    const img = el.querySelector && el.querySelector('img[alt]');
    if (img && clean(img.alt)) return clean(img.alt);
    return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '');
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.02;
  };
  const refOf = (el) => {
    let ref = S.byEl.get(el);
    if (!ref) {
      ref = 'e' + S.next++;
      S.byEl.set(el, ref);
    }
    S.byRef.set(ref, new WeakRef(el));
    return ref;
  };
  const find = (ref) => {
    const el = S.byRef.get(ref)?.deref();
    return el && el.isConnected ? el : null;
  };
  const submitsForm = (el) => {
    const tag = el.tagName.toLowerCase();
    const t = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'button') return !!el.form && (t === '' || t === 'submit');
    if (tag === 'input') return !!el.form && (t === 'submit' || t === 'image');
    return false;
  };
  const inLoginForm = (el) => {
    const f = el.form || el.closest('form');
    return !!(f && f.querySelector('input[type=password]'));
  };
`

const SELECTOR =
  'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]'

/** Skript: lesbarer Text + klickbare Elemente mit refs. */
export function buildSnapshotScript(maxElements = MAX_ELEMENTS, maxText = MAX_TEXT): string {
  return `(() => {${PRELUDE}
  const all = Array.from(document.querySelectorAll(${JSON.stringify(SELECTOR)}));
  const out = [];
  let more = 0;
  for (const el of all) {
    if (!visible(el)) continue;
    const role = roleOf(el);
    if (role === 'hidden') continue;
    if (out.length >= ${maxElements}) { more++; continue; }
    const tag = el.tagName.toLowerCase();
    const sensitive = isSensitive(el);
    const item = { ref: refOf(el), role, name: clip(nameOf(el), 80), tag };
    if (el.type && tag === 'input') item.type = String(el.type).toLowerCase();
    if (tag === 'a' && el.href) item.href = clip(el.href, 200);
    if ((tag === 'input' || tag === 'textarea') && !sensitive && el.value && role === 'textbox') item.value = clip(String(el.value), 60);
    if (tag === 'select' && el.selectedOptions && el.selectedOptions[0]) item.value = clip(clean(el.selectedOptions[0].text), 60);
    if (role === 'checkbox' || role === 'radio' || role === 'switch') item.checked = !!(el.checked || el.getAttribute('aria-checked') === 'true');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
    if (sensitive) item.sensitive = true;
    out.push(item);
  }
  const text = String(document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim();
  return { url: location.href, title: document.title || '', text: text.slice(0, ${maxText}), elements: out, moreElements: more };
})()`
}

export type ElementOp = 'inspect' | 'click' | 'focus' | 'type' | 'select'

/**
 * Skript für ein Element: inspect (Infos), click, focus (fokussieren + Inhalt markieren), select (Option wählen),
 * type (fokussieren, prüfen dass der Fokus auf dem Ziel liegt und kein Passwort-/Zahlungsfeld ist, dann im selben
 * Skript per execCommand einfügen – kein Zeitfenster, in dem die Seite den Fokus umlenken kann).
 */
export function buildElementScript(ref: string, op: ElementOp, arg?: string): string {
  return `(() => {${PRELUDE}
  const ref = ${JSON.stringify(ref)};
  const op = ${JSON.stringify(op)};
  const arg = ${JSON.stringify(arg ?? '')};
  const el = find(ref);
  if (!el) return { found: false };
  const tag = el.tagName.toLowerCase();
  const info = {
    found: true, tag, type: (el.getAttribute('type') || '').toLowerCase() || undefined, role: roleOf(el),
    name: clip(nameOf(el), 80), disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
    sensitive: isSensitive(el), submits: submitsForm(el), inLoginForm: inLoginForm(el),
    editable: (tag === 'input' && !['button','submit','reset','image','checkbox','radio','file'].includes((el.type || '').toLowerCase())) || tag === 'textarea' || el.isContentEditable,
    isSelect: tag === 'select', href: tag === 'a' ? el.href : undefined
  };
  if (op === 'inspect') return info;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (op === 'click') { el.click(); return info; }
  if (op === 'focus' || op === 'type') {
    el.focus();
    if (typeof el.select === 'function') el.select();
    else if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    const act = document.activeElement;
    info.focused = !!act && (act === el || (el.isContentEditable && el.contains(act)));
    if (act && isSensitive(act)) info.sensitive = true;
    if (op === 'focus') return info;
    if (!info.focused) return Object.assign(info, { error: 'Der Fokus liegt nicht auf dem Ziel-Feld.' });
    if (info.sensitive) return info;
    let ok = false;
    try { ok = document.execCommand('insertText', false, arg); } catch (e) { ok = false; }
    info.inserted = !!ok;
    return info;
  }
  if (op === 'select') {
    const opts = Array.from(el.options || []);
    const want = arg.trim().toLowerCase();
    const o = opts.find((x) => x.value.toLowerCase() === want) || opts.find((x) => clean(x.text).toLowerCase() === want) || opts.find((x) => clean(x.text).toLowerCase().includes(want));
    if (!o) return Object.assign(info, { error: 'Option nicht gefunden. Vorhanden: ' + opts.map((x) => clean(x.text)).slice(0, 30).join(' | ') });
    el.value = o.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return Object.assign(info, { selected: clean(o.text) });
  }
  return info;
})()`
}

const clipText = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Eine Zeile je Element, z. B. `[e3] button „Anmelden“ (deaktiviert)`. */
export function formatElement(e: SnapshotElement): string {
  const parts = [`[${e.ref}]`, e.role === 'clickable' ? `${e.tag} (klickbar)` : e.role]
  if (e.type && e.role === 'textbox' && e.type !== 'text') parts.push(`(${e.type})`)
  if (e.name) parts.push(`„${e.name}“`)
  if (e.value) parts.push(`= „${e.value}“`)
  if (e.checked !== undefined) parts.push(e.checked ? '[x]' : '[ ]')
  if (e.href && e.role === 'link') parts.push(`→ ${e.href}`)
  const flags: string[] = []
  if (e.disabled) flags.push('deaktiviert')
  if (e.sensitive) flags.push('geschützt, Tippen nicht erlaubt')
  if (flags.length) parts.push(`(${flags.join(', ')})`)
  return parts.join(' ')
}

/** Lesbarer Seitenauszug für den Thread. */
export function formatSnapshot(raw: RawSnapshot, opts: { maxText?: number } = {}): string {
  const maxText = opts.maxText ?? MAX_TEXT
  const text = clipText((raw.text ?? '').trim(), maxText)
  const lines = [`Seite: ${raw.title || '(ohne Titel)'}`, `Adresse: ${raw.url}`, '', '## Text', text || '(kein sichtbarer Text)', '', '## Bedienelemente (ref für browser_click / browser_type)']
  if (!raw.elements.length) lines.push('(keine gefunden)')
  for (const e of raw.elements) lines.push(formatElement(e))
  if (raw.moreElements > 0) lines.push(`… und ${raw.moreElements} weitere (nicht aufgeführt)`)
  return lines.join('\n')
}

/** Prüft die Rückgabe aus der Seite, damit eine feindliche Seite keine kaputten Strukturen unterschieben kann. */
export function sanitizeRawSnapshot(v: unknown): RawSnapshot {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const str = (x: unknown, n: number) => clipText(typeof x === 'string' ? x : '', n)
  const els = Array.isArray(o.elements) ? o.elements : []
  return {
    url: str(o.url, 2000),
    title: str(o.title, 300),
    text: str(o.text, MAX_TEXT * 2),
    moreElements: typeof o.moreElements === 'number' ? o.moreElements : 0,
    elements: els.slice(0, MAX_ELEMENTS).flatMap((x) => {
      const e = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
      if (typeof e.ref !== 'string' || !/^e\d+$/.test(e.ref)) return []
      const out: SnapshotElement = { ref: e.ref, role: str(e.role, 30) || 'clickable', name: str(e.name, 80), tag: str(e.tag, 20) }
      if (typeof e.type === 'string') out.type = str(e.type, 20)
      if (typeof e.href === 'string') out.href = str(e.href, 200)
      if (typeof e.value === 'string') out.value = str(e.value, 60)
      if (typeof e.checked === 'boolean') out.checked = e.checked
      if (e.disabled === true) out.disabled = true
      if (e.sensitive === true) out.sensitive = true
      return [out]
    })
  }
}
