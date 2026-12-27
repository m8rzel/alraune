// Background of the Alraune extension: keeps the connection to the app (Native Messaging), shows the badge on the icon
// and gathers the tabs in which agents work into the "Alraune" tab group.
// For "My Chrome" it also passes Alraune's control commands on to Alraune's own tabs (control.js). It draws nothing into
// pages – Alraune sets cursor and status bar itself.
import { createControl } from './control.js'
import { HOST_NAME, PROTOCOL, browserName, groupPlan, badgeFor, hostErrorReason, msg, tabMarkerFromUrl } from './lib.js'

const state = { app: null, reason: 'connecting', sessions: [], appVersion: null }
const ui = new Set()
const pending = new Map()
let port = null
let retryMs = 2000
let retryTimer = null
const control = createControl(chrome, (m) => port?.postMessage(m))
/** windowId → tab group we created */
const groups = new Map()
/**
 * Tab mode: start marker (about:blank#alraune-…) → tab ID. In memory only: as long as the Native Messaging connection
 * is up, the service worker stays awake; no additional permission ("storage").
 */
const markers = new Map()

function rememberMarker(tab) {
  const m = tabMarkerFromUrl(tab.pendingUrl || tab.url)
  if (!m || typeof tab.id !== 'number' || markers.get(m) === tab.id) return
  markers.set(m, tab.id)
  void syncGroups()
}
chrome.tabs.onCreated.addListener(rememberMarker)
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.url) rememberMarker(tab)
})
chrome.tabs.onRemoved.addListener((id) => {
  for (const [m, t] of markers) if (t === id) markers.delete(m)
})

/** Which Alraune data folder this copy comes from (Alraune creates it when copying; missing in developer copies) */
const location = fetch(chrome.runtime.getURL('alraune-location.json'))
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => (j && typeof j.dataDir === 'string' ? j.dataDir : null))
  .catch(() => null)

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
    control.stop()
    for (const [, p] of pending) p({ ok: false, error: msg('connectionLost') })
    pending.clear()
    scheduleRetry(reason)
  })
  const p = port
  void location.then((dataDir) => {
    if (port === p) p.postMessage({ type: 'hello', extensionVersion: chrome.runtime.getManifest().version, protocol: PROTOCOL, browser: browserName(navigator.userAgentData?.brands), ...(dataDir ? { location: dataDir } : {}) })
  })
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
  if (!msg || typeof msg !== 'object' || control.handle(msg)) return
  switch (msg.type) {
    case 'status':
      state.app = !!msg.app
      state.reason = msg.app ? null : msg.reason || 'not-running'
      if (!msg.app) {
        state.sessions = []
        control.stop()
      }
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

/**
 * Put agent tabs into the "Alraune" group (blue), one group per window: clearer than one group per thread;
 * which tab belongs to which thread is shown by tab titles and the side panel. Own window per agent: all tabs in it;
 * tab mode: only the tabs recognized by their start marker.
 */
async function syncGroups() {
  const windows = new Map()
  for (const s of state.sessions) {
    if (typeof s.chromeWindowId !== 'number') continue
    const w = windows.get(s.chromeWindowId) || { own: null }
    // Whole window only if Alraune explicitly reports it as its own; otherwise only tabs recognized by the marker
    if (s.chromeOwnWindow === true) w.all = true
    else if (s.chromeTabMarker) {
      w.own = w.own || new Set()
      const id = markers.get(s.chromeTabMarker)
      if (typeof id === 'number') w.own.add(id)
    }
    windows.set(s.chromeWindowId, w)
  }
  for (const [windowId, w] of windows) {
    try {
      const tabs = await chrome.tabs.query({ windowId })
      const plan = groupPlan(tabs, groups.get(windowId) ?? null, w.all ? null : w.own || new Set())
      if (!plan) continue
      const groupId = await chrome.tabs.group(plan.groupId === null ? { tabIds: plan.tabIds, createProperties: { windowId } } : { tabIds: plan.tabIds, groupId: plan.groupId })
      groups.set(windowId, groupId)
      await chrome.tabGroups.update(groupId, { title: 'Alraune', color: 'blue' })
    } catch {
      /* window already closed or similar */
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
    if (!port) return reply({ ok: false, error: msg('notConnected') })
    const id = crypto.randomUUID()
    pending.set(id, reply)
    const msg = m.type === 'message' ? { type: 'message', id, threadId: m.threadId, text: m.text } : { type: m.type, id, key: m.key }
    port.postMessage(msg)
    setTimeout(() => {
      if (pending.delete(id)) reply({ ok: false, error: msg('noAnswer') })
    }, 15000)
  })
  p.onDisconnect.addListener(() => ui.delete(p))
})

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {})
connect()
