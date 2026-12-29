// Pure helper functions of the extension (without chrome.*), also used in Alraune's tests.
export const HOST_NAME = 'work.alraune.bridge'
export const PROTOCOL = 3
export const ACCENT = '#3E63FF'

/** Text from _locales/<lang>/messages.json via chrome.i18n (English by default, German for a German Chrome). */
export function msg(key, ...subs) {
  const i18n = globalThis.chrome?.i18n
  const s = i18n?.getMessage ? i18n.getMessage(key, subs.map(String)) : ''
  return s || key
}

/**
 * Which tabs of a window still need to go into the "Alraune" group. Own window per agent (ownTabIds missing): all tabs
 * in it belong to the agent. Tab mode: only the tabs from ownTabIds (recognized via the start marker), never other tabs.
 * null = nothing to do.
 */
export function groupPlan(tabs, groupId, ownTabIds = null) {
  const tabIds = tabs
    .filter((t) => typeof t.id === 'number' && (!ownTabIds || ownTabIds.has(t.id)) && (groupId === null || t.groupId !== groupId))
    .map((t) => t.id)
  if (!tabIds.length) return null
  return { tabIds, groupId: groupId ?? null }
}

/** Badge on the icon: number of working agents. */
export function badgeFor(sessions, app) {
  const running = sessions.filter((s) => s.running).length
  if (app === false) return { text: '', color: ACCENT, title: msg('badgeNotConnected') }
  if (!running) return { text: '', color: ACCENT, title: msg('badgeIdle') }
  return { text: String(running), color: ACCENT, title: running === 1 ? msg('badgeOne') : msg('badgeMany', running) }
}

/** Error text of chrome.runtime.lastError when the host disconnects → reason for the display. */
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

/** "now", "12 s ago", "3 min ago", "2 h ago" */
export function relTime(iso, now = Date.now()) {
  const d = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (d < 5) return msg('timeNow')
  if (d < 60) return msg('timeSeconds', d)
  if (d < 3600) return msg('timeMinutes', Math.floor(d / 60))
  return msg('timeHours', Math.floor(d / 3600))
}

/** Short address: host + path without protocol. */
export function shortUrl(url) {
  if (!url) return ''
  try {
    const u = new URL(url)
    return (u.host + u.pathname + u.search).replace(/\/$/, '')
  } catch {
    return url
  }
}

/** Sessions sorted: those of the current window first, then running ones, then by time. */
export function orderSessions(sessions, windowId) {
  return [...sessions].sort((a, b) => {
    const ah = a.chromeWindowId === windowId ? 1 : 0
    const bh = b.chromeWindowId === windowId ? 1 : 0
    if (ah !== bh) return bh - ah
    if (a.running !== b.running) return a.running ? -1 : 1
    return String(b.updatedAt).localeCompare(String(a.updatedAt))
  })
}

/**
 * Name of this browser from navigator.userAgentData.brands ("Google Chrome", "Microsoft Edge" …), otherwise null.
 * Alraune uses it to pick the right one if the extension runs in several browsers.
 */
export function browserName(brands) {
  const names = (Array.isArray(brands) ? brands : []).map((b) => String(b?.brand ?? '')).filter((n) => n && !/not.*brand/i.test(n))
  return names.find((n) => n !== 'Chromium') ?? names[0] ?? null
}

/** Start marker of an Alraune tab from its address (about:blank#alraune-…), otherwise null. */
export function tabMarkerFromUrl(url) {
  const m = /^about:blank#(alraune-[0-9a-f]{8,64})$/.exec(typeof url === 'string' ? url : '')
  return m ? m[1] : null
}

/** Only real children: null/undefined/false are dropped (replaceChildren would otherwise turn them into the text "null"). */
export function compact(...nodes) {
  return nodes.filter((n) => n !== null && n !== undefined && n !== false && n !== '')
}

/**
 * What the popup shows. kind: connecting | setup | off (Alraune closed) | idle (connected, nobody working) | working.
 * running: working agents; recent: up to two paused ones, so you can see what ran last.
 */
export function popupModel(state) {
  // one row per key; without a key it cannot be displayed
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

/** Second line of a popup row: current step, otherwise page, otherwise project. Never "null"/"undefined". */
export function rowSubtitle(s) {
  const t = (x) => (typeof x === 'string' && x.trim() ? x.trim() : '')
  if (!s.running) return t(s.projectName) ? msg('rowPausedIn', t(s.projectName)) : msg('rowPaused')
  return t(s.step) || (t(s.title) ? msg('rowOnPage', t(s.title)) : '') || shortUrl(t(s.url)) || msg('rowWorking')
}

/** Initials per agent (key: display name, as Alraune sends it); same as HARNESS_INITIALS in the app, tests/extension-popup.test.ts compares them. */
const INITIALS = { 'Claude Code': 'CC', Codex: 'Cx', 'Gemini CLI': 'Ge', OpenCode: 'OC', 'Grok Build': 'Gr' }

/** Initials for the neutral tile of an agent; unknown names: from their first letters. */
export function initials(name) {
  if (Object.hasOwn(INITIALS, name || '')) return INITIALS[name]
  const words = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return '·'
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase()
}
