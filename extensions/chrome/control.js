// Controls Alraune's own tabs for "My Chrome" via chrome.debugger. Unlike remote debugging (chrome://inspect), Chrome
// does not ask on every connection for this: the permission is granted once when the extension is loaded.
//
// The extension decides nothing itself. Alraune sends DevTools protocol (CDP) messages over the paired connection, this
// file passes them on – but only to tabs it created here for Alraune (and their children), and only the domains in
// ALLOWED. The few browser-level commands the driver needs are answered with chrome.tabs/chrome.windows.
import { tabMarkerFromUrl } from './lib.js'

/** Characters per message part: at most 3 bytes each, so always below the 900 kB of the bridge. */
export const CDP_PART = 200_000
const DEBUGGER_VERSION = '1.3'
const ALLOWED = /^(Page|Runtime|Fetch|Input|Emulation)\.[A-Za-z]+$/

/** Split a message into parts; never inside a surrogate pair (Chrome would replace the halves). */
export function cdpParts(text, size = CDP_PART) {
  const parts = []
  let i = 0
  while (i < text.length) {
    let end = Math.min(text.length, i + size)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    parts.push(text.slice(i, end))
    i = end
  }
  return parts.length ? parts : ['']
}

export function isAllowedMethod(method) {
  return typeof method === 'string' && (ALLOWED.test(method) || method === 'Target.setAutoAttach')
}

/** post(msg) sends to Alraune. chrome is passed in so that this can be tested. */
export function createControl(chrome, post) {
  let channel = null
  let incoming = ''
  /** tabId → { targetId, sessionId, children: Set(sessionId of frames and workers) } – only tabs created here */
  const own = new Map()

  const send = (obj) => {
    if (!channel) return
    const parts = cdpParts(JSON.stringify(obj))
    parts.forEach((data, i) => post({ type: 'cdp', channel, data, more: i < parts.length - 1 }))
  }
  const tabByTarget = (targetId) => {
    const e = [...own].find(([, t]) => t.targetId === targetId)
    if (!e) throw new Error('No target with given id found')
    return e
  }
  /** CDP session → where chrome.debugger has to send it */
  const debuggee = (sessionId) => {
    for (const [tabId, t] of own) {
      if (t.sessionId === sessionId) return { tabId }
      if (t.children.has(sessionId)) return { tabId, sessionId }
    }
    throw new Error('Session with given id not found')
  }

  async function createTarget({ url, newWindow, background }) {
    if (url !== 'about:blank' && !tabMarkerFromUrl(url)) throw new Error('Only empty tabs can be created')
    const forChannel = channel
    const newest = async () => (await chrome.windows.create({ url, focused: !background, type: 'normal' })).tabs[0]
    let tab
    if (newWindow) tab = await newest()
    else {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null)
      // Alraune tabs do not go into incognito windows
      tab = win && !win.incognito ? await chrome.tabs.create({ windowId: win.id, url, active: !background }) : await newest()
    }
    const target = (await chrome.debugger.getTargets()).find((t) => t.tabId === tab.id)
    if (!target || channel !== forChannel) {
      await chrome.tabs.remove(tab.id).catch(() => {})
      throw new Error('The tab could not be created')
    }
    own.set(tab.id, { targetId: target.id, sessionId: null, children: new Set() })
    return { targetId: target.id }
  }

  async function closeTarget(targetId) {
    await chrome.tabs.remove(tabByTarget(targetId)[0])
    return { success: true }
  }

  async function browserCommand(method, params) {
    switch (method) {
      case 'Browser.getVersion':
        return { product: 'Chrome', userAgent: navigator.userAgent }
      case 'Target.createTarget':
        return createTarget(params)
      case 'Target.closeTarget':
        return closeTarget(params.targetId)
      case 'Target.attachToTarget': {
        const [tabId, t] = tabByTarget(params.targetId)
        await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION)
        t.sessionId = crypto.randomUUID()
        return { sessionId: t.sessionId }
      }
      case 'Target.getTargetInfo': {
        const [tabId] = tabByTarget(params.targetId)
        const tab = await chrome.tabs.get(tabId)
        return { targetInfo: { targetId: params.targetId, type: 'page', url: tab.url ?? '', title: tab.title ?? '', active: tab.active === true } }
      }
      case 'Target.activateTarget':
        await chrome.tabs.update(tabByTarget(params.targetId)[0], { active: true })
        return {}
      case 'Browser.getWindowForTarget':
        return { windowId: (await chrome.tabs.get(tabByTarget(params.targetId)[0])).windowId }
      default:
        throw new Error(`'${method}' is not available`)
    }
  }

  async function run(m) {
    const params = m.params && typeof m.params === 'object' ? m.params : {}
    if (!m.sessionId) return browserCommand(m.method, params)
    const to = debuggee(m.sessionId)
    if (!isAllowedMethod(m.method)) throw new Error(`'${m.method}' is not available`)
    if (m.method === 'Page.bringToFront') {
      const { windowId } = await chrome.tabs.get(to.tabId)
      await chrome.windows.update(windowId, { focused: true })
    }
    return (await chrome.debugger.sendCommand(to, m.method, params)) ?? {}
  }

  /** Errors of chrome.debugger are the CDP error as JSON; the driver wants its text. */
  const errorText = (err) => {
    const text = String(err?.message ?? err)
    try {
      return JSON.parse(text).message ?? text
    } catch {
      return text
    }
  }

  async function onCdp(raw) {
    let m
    try {
      m = JSON.parse(raw)
    } catch {
      return
    }
    if (typeof m?.id !== 'number') return
    const forChannel = channel
    const answer = await run(m).then(
      (result) => ({ id: m.id, result }),
      (err) => ({ id: m.id, error: { message: errorText(err) } })
    )
    if (channel === forChannel) send(answer)
  }

  /**
   * End control (Alraune quit, crashed or reconnected) and close the tabs created for it: nobody can use them any more, they
   * would only pile up. Tabs the user took over with "Cancel" are no longer in `own` and stay.
   */
  function stop() {
    channel = null
    incoming = ''
    const tabIds = [...own.keys()]
    own.clear()
    for (const tabId of tabIds) chrome.tabs.remove(tabId).catch(() => {})
  }

  chrome.debugger.onEvent.addListener((source, method, params) => {
    const t = own.get(source.tabId)
    if (!t?.sessionId) return
    if (method === 'Target.attachedToTarget') t.children.add(params.sessionId)
    send({ method, params: params ?? {}, sessionId: source.sessionId ?? t.sessionId })
    if (method === 'Target.detachedFromTarget') t.children.delete(params.sessionId)
  })
  const gone = (tabId, reason) => {
    const t = own.get(tabId)
    if (!t) return
    own.delete(tabId)
    if (t.sessionId) send({ method: 'Target.detachedFromTarget', params: { sessionId: t.sessionId, targetId: t.targetId, reason } })
  }
  // chrome.debugger cannot hold new windows of a page before they load (remote debugging can). The driver's script in the
  // page already redirects them into the own tab; whatever still gets through is closed right away.
  chrome.tabs.onCreated.addListener((tab) => {
    if (own.has(tab.openerTabId) && !own.has(tab.id)) chrome.tabs.remove(tab.id).catch(() => {})
  })
  // canceled_by_user: "Cancel" in the bar Chrome shows while an extension controls a tab
  chrome.debugger.onDetach.addListener((source, reason) => gone(source.tabId, reason))
  chrome.tabs.onRemoved.addListener((tabId) => gone(tabId, 'target_closed'))

  return {
    /** Message from Alraune. true = it was for the control. */
    handle(msg) {
      if (msg.type === 'control') {
        stop()
        if (typeof msg.channel === 'string') channel = msg.channel
        return true
      }
      if (msg.type !== 'cdp') return false
      if (!channel || msg.channel !== channel || typeof msg.data !== 'string') return true
      incoming += msg.data
      if (msg.more) return true
      const raw = incoming
      incoming = ''
      void onCdp(raw)
      return true
    },
    stop
  }
}
