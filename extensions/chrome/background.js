// Hintergrund der Alraune-Erweiterung: hält die Verbindung zur App (Native Messaging), zeigt das Abzeichen am Symbol
// und fasst die Tabs, in denen Agenten arbeiten, in der Tab-Gruppe „Alraune“ zusammen.
// Die Erweiterung steuert keine Seiten und zeichnet nichts hinein – Cursor und Statusleiste setzt Alraune selbst.
import { HOST_NAME, PROTOCOL, groupPlan, badgeFor, hostErrorReason } from './lib.js'

const state = { app: null, reason: 'connecting', sessions: [], appVersion: null }
const ui = new Set()
const pending = new Map()
let port = null
let retryMs = 2000
let retryTimer = null
/** windowId → Tab-Gruppe, die wir angelegt haben */
const groups = new Map()

function publish() {
  for (const p of ui) p.postMessage({ type: 'state', state })
  const b = badgeFor(state.sessions, state.app)
  chrome.action.setBadgeText({ text: b.text })
  chrome.action.setBadgeBackgroundColor({ color: b.color })
  chrome.action.setTitle({ title: b.title })
}

function connect() {
  retryTimer = null
  try {
    port = chrome.runtime.connectNative(HOST_NAME)
  } catch {
    scheduleRetry('host-missing')
    return
  }
  port.onMessage.addListener(onHostMessage)
  port.onDisconnect.addListener(() => {
    const reason = hostErrorReason(chrome.runtime.lastError?.message)
    port = null
    for (const [, p] of pending) p({ ok: false, error: 'Verbindung zu Alraune unterbrochen' })
    pending.clear()
    scheduleRetry(reason)
  })
  port.postMessage({ type: 'hello', extensionVersion: chrome.runtime.getManifest().version, protocol: PROTOCOL })
}

function scheduleRetry(reason) {
  state.app = false
  state.reason = reason
  state.sessions = []
  publish()
  if (!retryTimer) retryTimer = setTimeout(connect, retryMs)
  retryMs = Math.min(retryMs * 2, 30000)
}

function onHostMessage(msg) {
  if (!msg || typeof msg !== 'object') return
  switch (msg.type) {
    case 'status':
      state.app = !!msg.app
      state.reason = msg.app ? null : msg.reason || 'not-running'
      if (!msg.app) state.sessions = []
      break
    case 'welcome':
      state.app = true
      state.reason = null
      state.appVersion = msg.appVersion || null
      retryMs = 2000
      break
    case 'sessions':
      state.sessions = Array.isArray(msg.sessions) ? msg.sessions : []
      void syncGroups()
      break
    case 'result': {
      const done = pending.get(msg.id)
      if (done) {
        pending.delete(msg.id)
        done({ ok: !!msg.ok, error: msg.error })
      }
      return
    }
    default:
      return
  }
  publish()
}

/** Agenten-Tabs je Fenster in die Gruppe „Alraune“ (blau) legen. */
async function syncGroups() {
  const windows = state.sessions.map((s) => s.chromeWindowId).filter((id) => typeof id === 'number')
  for (const windowId of new Set(windows)) {
    try {
      const tabs = await chrome.tabs.query({ windowId })
      const plan = groupPlan(tabs, groups.get(windowId) ?? null)
      if (!plan) continue
      const groupId = await chrome.tabs.group(plan.groupId === null ? { tabIds: plan.tabIds, createProperties: { windowId } } : { tabIds: plan.tabIds, groupId: plan.groupId })
      groups.set(windowId, groupId)
      await chrome.tabGroups.update(groupId, { title: 'Alraune', color: 'blue' })
    } catch {
      /* Fenster schon zu o. Ä. */
    }
  }
}

chrome.tabGroups.onRemoved.addListener((g) => {
  for (const [w, id] of groups) if (id === g.id) groups.delete(w)
})

chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'ui' || p.sender?.id !== chrome.runtime.id) return
  ui.add(p)
  p.postMessage({ type: 'state', state })
  p.onMessage.addListener((m) => {
    if (!m || typeof m !== 'object' || typeof m.req !== 'string') return
    const reply = (r) => p.postMessage({ type: 'reply', req: m.req, ...r })
    if (!['stop', 'focus', 'message'].includes(m.type)) return
    if (!port) return reply({ ok: false, error: 'Alraune ist nicht verbunden' })
    const id = crypto.randomUUID()
    pending.set(id, reply)
    const msg = m.type === 'message' ? { type: 'message', id, threadId: m.threadId, text: m.text } : { type: m.type, id, key: m.key }
    port.postMessage(msg)
    setTimeout(() => {
      if (pending.delete(id)) reply({ ok: false, error: 'Keine Antwort von Alraune' })
    }, 15000)
  })
  p.onDisconnect.addListener(() => ui.delete(p))
})

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {})
connect()
