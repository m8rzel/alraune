// Reine Hilfsfunktionen der Erweiterung (ohne chrome.*), auch in den Tests von Alraune genutzt.
export const HOST_NAME = 'work.alraune.bridge'
export const PROTOCOL = 2
export const ACCENT = '#3E63FF'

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
  if (app === false) return { text: '', color: ACCENT, title: 'Alraune – nicht verbunden' }
  if (!running) return { text: '', color: ACCENT, title: 'Alraune – kein Agent im Browser' }
  return { text: String(running), color: ACCENT, title: running === 1 ? 'Alraune – 1 Agent arbeitet' : `Alraune – ${running} Agenten arbeiten` }
}

/** Fehlertext von chrome.runtime.lastError beim Trennen des Hosts → Grund für die Anzeige. */
export function hostErrorReason(message) {
  const m = String(message || '')
  if (/not found|forbidden/i.test(m)) return 'host-missing'
  if (/exited|crash/i.test(m)) return 'host-exited'
  return 'not-running'
}

export const REASON_TEXT = {
  connecting: 'Verbinde …',
  'host-missing': 'Nicht eingerichtet',
  'host-exited': 'Alraune nicht erreichbar',
  'not-configured': 'Nicht eingerichtet',
  'not-running': 'Alraune ist zu',
  'app-closed': 'Alraune ist zu'
}

export function statusPill(state) {
  if (state.app) return { state: 'connected', text: 'Verbunden' }
  const setup = state.reason === 'host-missing' || state.reason === 'not-configured'
  return { state: setup ? 'setup' : 'off', text: REASON_TEXT[state.reason] || 'Nicht verbunden' }
}

const ENGINE = { builtin: 'eingebaut', 'chrome-profile': 'Chrome-Profil', 'chrome-user': 'Mein Chrome' }

export function metaLine(s) {
  return [s.harness || null, s.projectName || null, ENGINE[s.engine] || null].filter(Boolean).join(' · ')
}

/** „jetzt“, „vor 12 s“, „vor 3 min“, „vor 2 h“ */
export function relTime(iso, now = Date.now()) {
  const d = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (d < 5) return 'jetzt'
  if (d < 60) return `vor ${d} s`
  if (d < 3600) return `vor ${Math.floor(d / 60)} min`
  return `vor ${Math.floor(d / 3600)} h`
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
