// Reine Hilfsfunktionen der Erweiterung (ohne chrome.*), auch in den Tests von Alraune genutzt.
export const HOST_NAME = 'work.alraune.bridge'
export const PROTOCOL = 2
export const ACCENT = '#3E63FF'

/** Text from _locales/<lang>/messages.json via chrome.i18n (English by default, German for a German Chrome). */
export function msg(key, ...subs) {
  const i18n = globalThis.chrome?.i18n
  const s = i18n?.getMessage ? i18n.getMessage(key, subs.map(String)) : ''
  return s || key
}

/**
 * Welche Tabs eines Fensters noch in die Gruppe „Alraune“ müssen. Eigenes Fenster je Agent (ownTabIds fehlt): alle Tabs
 * darin gehören dem Agenten. Tab-Modus: nur die Tabs aus ownTabIds (über die Startkennung erkannt), nie fremde Tabs.
 * null = nichts zu tun.
 */
export function groupPlan(tabs, groupId, ownTabIds = null) {
  const tabIds = tabs
    .filter((t) => typeof t.id === 'number' && (!ownTabIds || ownTabIds.has(t.id)) && (groupId === null || t.groupId !== groupId))
    .map((t) => t.id)
  if (!tabIds.length) return null
  return { tabIds, groupId: groupId ?? null }
}

/** Abzeichen am Symbol: Zahl der arbeitenden Agenten. */
export function badgeFor(sessions, app) {
  const running = sessions.filter((s) => s.running).length
  if (app === false) return { text: '', color: ACCENT, title: msg('badgeNotConnected') }
  if (!running) return { text: '', color: ACCENT, title: msg('badgeIdle') }
  return { text: String(running), color: ACCENT, title: running === 1 ? msg('badgeOne') : msg('badgeMany', running) }
}

/** Fehlertext von chrome.runtime.lastError beim Trennen des Hosts → Grund für die Anzeige. */
export function hostErrorReason(message) {
  const m = String(message || '')
  if (/not found|forbidden/i.test(m)) return 'host-missing'
  if (/exited|crash/i.test(m)) return 'host-exited'
  return 'not-running'
}

/** Message key per reason (see _locales). */
export const REASON_TEXT = {
  connecting: 'reasonConnecting',
  'host-missing': 'reasonSetup',
  'host-exited': 'reasonUnreachable',
  'not-configured': 'reasonSetup',
  'not-running': 'reasonClosed',
  'app-closed': 'reasonClosed'
}

export function statusPill(state) {
  if (state.app) return { state: 'connected', text: msg('pillConnected') }
  const setup = state.reason === 'host-missing' || state.reason === 'not-configured'
  return { state: setup ? 'setup' : 'off', text: msg(REASON_TEXT[state.reason] || 'pillNotConnected') }
}

const ENGINE = { builtin: 'engineBuiltin', 'chrome-profile': 'engineChromeProfile', 'chrome-user': 'engineChromeUser' }

export function metaLine(s) {
  return [s.harness || null, s.projectName || null, ENGINE[s.engine] ? msg(ENGINE[s.engine]) : null].filter(Boolean).join(' · ')
}

/** „jetzt“, „vor 12 s“, „vor 3 min“, „vor 2 h“ */
export function relTime(iso, now = Date.now()) {
  const d = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (d < 5) return msg('timeNow')
  if (d < 60) return msg('timeSeconds', d)
  if (d < 3600) return msg('timeMinutes', Math.floor(d / 60))
  return msg('timeHours', Math.floor(d / 3600))
}

/** Adresse kurz: Host + Pfad ohne Protokoll. */
export function shortUrl(url) {
  if (!url) return ''
  try {
    const u = new URL(url)
    return (u.host + u.pathname + u.search).replace(/\/$/, '')
  } catch {
    return url
  }
}

/** Sitzungen sortiert: die des aktuellen Fensters zuerst, dann laufende, dann nach Zeit. */
export function orderSessions(sessions, windowId) {
  return [...sessions].sort((a, b) => {
    const ah = a.chromeWindowId === windowId ? 1 : 0
    const bh = b.chromeWindowId === windowId ? 1 : 0
    if (ah !== bh) return bh - ah
    if (a.running !== b.running) return a.running ? -1 : 1
    return String(b.updatedAt).localeCompare(String(a.updatedAt))
  })
}

/** Startkennung eines Alraune-Tabs aus seiner Adresse (about:blank#alraune-…), sonst null. */
export function tabMarkerFromUrl(url) {
  const m = /^about:blank#(alraune-[0-9a-f]{8,64})$/.exec(typeof url === 'string' ? url : '')
  return m ? m[1] : null
}

/** Nur echte Kinder: null/undefined/false fallen weg (replaceChildren machte daraus sonst den Text „null“). */
export function compact(...nodes) {
  return nodes.filter((n) => n !== null && n !== undefined && n !== false && n !== '')
}

/**
 * Was das Popup zeigt. kind: connecting | setup | off (Alraune zu) | idle (verbunden, niemand arbeitet) | working.
 * running: arbeitende Agenten; recent: bis zu zwei pausierte, damit man sieht, was zuletzt lief.
 */
export function popupModel(state) {
  // je Schlüssel eine Zeile; ohne Schlüssel nicht anzeigbar
  const keys = new Set()
  const sessions = (Array.isArray(state?.sessions) ? state.sessions : []).filter((s) => s && typeof s === 'object' && typeof s.key === 'string' && s.key && !keys.has(s.key) && keys.add(s.key))
  const running = sessions.filter((s) => s.running)
  const recent = sessions.filter((s) => !s.running).slice(0, 2)
  let kind
  if (state?.app) kind = running.length ? 'working' : 'idle'
  else if (state?.app == null || state?.reason === 'connecting') kind = 'connecting'
  else kind = state.reason === 'host-missing' || state.reason === 'not-configured' ? 'setup' : 'off'
  const pill =
    kind === 'working'
      ? { state: 'working', text: running.length === 1 ? msg('pillWorkingOne') : msg('pillWorkingMany', running.length) }
      : kind === 'idle'
        ? { state: 'connected', text: msg('pillConnected') }
        : kind === 'connecting'
          ? { state: 'connecting', text: msg('reasonConnecting') }
          : statusPill(state)
  return { kind, pill, running, recent }
}

/** Zweite Zeile einer Zeile im Popup: aktueller Schritt, sonst Seite, sonst Projekt. Nie „null“/„undefined“. */
export function rowSubtitle(s) {
  const t = (x) => (typeof x === 'string' && x.trim() ? x.trim() : '')
  if (!s.running) return t(s.projectName) ? msg('rowPausedIn', t(s.projectName)) : msg('rowPaused')
  return t(s.step) || (t(s.title) ? msg('rowOnPage', t(s.title)) : '') || shortUrl(t(s.url)) || msg('rowWorking')
}

/** Kurzzeichen für Harnesses ohne Logo („Claude Code“ → „CC“) */
export function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return '·'
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase()
}
