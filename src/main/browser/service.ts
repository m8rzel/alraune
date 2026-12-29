// Browser logic for the MCP tools: website permissions, extra cards for forms, activity cards.
// Without Electron (the window sits behind BrowserDriver), testable with a substitute driver.
import type { PermissionCardView } from '@shared/permission-card'
import { getRepo } from '../context'
import { recheckOpenPermissionCards, requestDecisionAndWait } from '../mcp/tools'
import { effectivePermissions, getPermissions, rememberAllWebsites } from '../permissions/store'
import { recordBrowserActivity } from './activity'
import { getBrowserDriver, type PageState } from './driver'
import { revokeGrant, sqliteGrantStore } from './grants-repo'
import { BrowserToolError, isLocalSite, parseTarget, SiteAccess, siteChoiceFromAnswer, siteOf, siteOptions } from './origins'
import { buildElementScript, buildSnapshotScript, FIELD_LIMITS, formatSnapshot, FULL_FIELD_LIMITS, MAX_ELEMENTS, MAX_TEXT, sanitizeRawSnapshot, type ElementInfo } from './snapshot'
import { PRODUCT_NAME } from '@shared/brand'
import { BROWSER_OVERLAY_SETTING_KEY, normalizeOverlaySetting } from '@shared/browser-engine'
import type { LiveBrowserSession } from '@shared/extension-bridge'
import { HARNESS_LABELS } from '@shared/types'
import { endLive, getLive, setLiveField, updateLive } from './live'
import { buildOverlayScript, overlayStepText, overlayTitle, type OverlayCommand, type OverlayStep } from './overlay'
import { t } from '@shared/i18n'

export interface BrowserScope {
  projectId: string
  threadId: string | null
}

export const TIMEOUTS = {
  load: 25_000,
  script: 8_000,
  settle: 5_000
}

/** One window per thread; without a thread context one per project. */
export const windowKeyOf = (scope: BrowserScope): string => scope.threadId ?? `project:${scope.projectId}`

const access = new SiteAccess(sqliteGrantStore)
const pendingAsks = new Map<string, Promise<void>>()

export function getSiteAccess(): SiteAccess {
  return access
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Who wants something, for the user's decision cards: one whole sentence per case, so no fragments get translated. */
function threadTitleOf(scope: BrowserScope): string | null {
  return scope.threadId ? (getRepo().getThread(scope.threadId)?.title ?? null) : null
}

type Vars = Record<string, string>
/** Thread or coordinator: two whole sentences, picked by who is asking. */
function byWho(scope: BrowserScope, forThread: (v: Vars) => string, forCoordinator: (v: Vars) => string, vars: Vars): string {
  const title = threadTitleOf(scope)
  return title !== null ? forThread({ ...vars, title }) : forCoordinator(vars)
}

const askOpen = (scope: BrowserScope, site: string, url: string): string =>
  byWho(scope, (v) => t('Thread “{title}” wants to open {site} ({url}).', v), (v) => t('The coordinator wants to open {site} ({url}).', v), { site, url })

const askSubmit = (scope: BrowserScope, site: string, label: string, login: boolean): string =>
  login
    ? byWho(scope, (v) => t('Thread “{title}” wants to submit a sign-in form on {site} (button {label}).', v), (v) => t('The coordinator wants to submit a sign-in form on {site} (button {label}).', v), { site, label })
    : byWho(scope, (v) => t('Thread “{title}” wants to submit a form on {site} (button {label}).', v), (v) => t('The coordinator wants to submit a form on {site} (button {label}).', v), { site, label })

const askType = (scope: BrowserScope, site: string, label: string, kind: 'login-submit' | 'login' | 'submit', text: string): string =>
  kind === 'login-submit'
    ? byWho(scope, (v) => t('Thread “{title}” wants to fill in and submit a sign-in form on {site} (field {label}).', v), (v) => t('The coordinator wants to fill in and submit a sign-in form on {site} (field {label}).', v), { site, label })
    : kind === 'login'
      ? byWho(scope, (v) => t('Thread “{title}” wants to type into a sign-in form on {site} (field {label}).', v), (v) => t('The coordinator wants to type into a sign-in form on {site} (field {label}).', v), { site, label })
      : byWho(scope, (v) => t('Thread “{title}” wants to submit a form on {site} (field {label}, text “{text}”).', v), (v) => t('The coordinator wants to submit a form on {site} (field {label}, text “{text}”).', v), { site, label, text })

function windowTitle(scope: BrowserScope): string {
  const title = threadTitleOf(scope)
  const p = getRepo().getProject(scope.projectId)
  return t('{product} browser – {title}', { product: PRODUCT_NAME, title: title ?? p?.name ?? t('Project') })
}

// ── Watching: cursor and status bar in the page (overlay.ts) ──────────────────────────────────────────────

/** Windows that may currently have an overlay (to remove it when turned off). */
const overlayKeys = new Set<string>()

export function overlayEnabled(): boolean {
  try {
    return normalizeOverlaySetting(getRepo().getSetting<unknown>(BROWSER_OVERLAY_SETTING_KEY, true))
  } catch {
    return false
  }
}

function overlayHeading(scope: BrowserScope): string {
  return overlayTitle(threadTitleOf(scope) ?? getRepo().getProject(scope.projectId)?.name ?? null)
}

/** Run an overlay command. Never fails outwardly: watching must not disturb the agent's work. */
async function overlay(key: string, cmd: OverlayCommand): Promise<void> {
  if (!overlayEnabled()) return
  overlayKeys.add(key)
  try {
    await getBrowserDriver().evaluate(key, buildOverlayScript(cmd), 1_500)
  } catch {
    /* page is loading or the like – the next step puts it back */
  }
}

/**
 * Keep the running session up to date for viewers outside the thread (Chrome extension): current step, page,
 * thread state. `fresh` = new step (otherwise only refresh page/state, e.g. after a navigation).
 */
function liveStep(scope: BrowserScope, key: string, step: OverlayStep, fresh = true): void {
  try {
    const d = getBrowserDriver()
    const page = d.state(key)
    const th = scope.threadId ? getRepo().getThread(scope.threadId) : null
    const isNew = !getLive(key)
    updateLive(
      key,
      () => ({
        threadId: scope.threadId,
        projectId: scope.projectId,
        threadTitle: th?.title ?? getRepo().getProject(scope.projectId)?.name ?? t('Project'),
        projectName: getRepo().getProject(scope.projectId)?.name ?? '',
        harness: th?.harness ? (HARNESS_LABELS[th.harness] ?? th.harness) : null,
        running: true,
        engine: (d.engineOf?.(key) as LiveBrowserSession['engine'] | null) ?? 'builtin',
        chromeWindowId: null,
        step: '',
        url: null,
        title: null
      }),
      {
        url: page?.url ?? null,
        title: page?.title ?? null,
        running: th ? th.status === 'running' : true,
        ...(fresh ? { addStep: { action: step.action, text: overlayStepText(step) } } : {})
      }
    )
    // Look up the window ID in Chrome (for the extension's tab group) once
    if (isNew && d.windowIdOf) void d.windowIdOf(key).then((id) => id !== null && setLiveField(key, { chromeWindowId: id }), () => {})
    if (isNew && d.tabMarkerOf) {
      const marker = d.tabMarkerOf(key)
      const engine = d.engineOf?.(key)
      setLiveField(key, { chromeTabMarker: marker, chromeOwnWindow: !!engine && engine !== 'builtin' && marker === null })
    }
  } catch {
    /* watching must never disturb the tools */
  }
}

const overlayStatus = (scope: BrowserScope, key: string, step: OverlayStep, fresh = true) => {
  liveStep(scope, key, step, fresh)
  return overlay(key, { op: 'status', title: overlayHeading(scope), step: overlayStepText(step) })
}

/** Let the cursor glide to the element (waits for the movement), then the click pulse if clicking. */
async function overlayPoint(scope: BrowserScope, key: string, ref: string, step: OverlayStep): Promise<void> {
  liveStep(scope, key, step)
  const mode = step.action === 'click' || step.action === 'type' || step.action === 'select' ? step.action : undefined
  await overlay(key, { op: 'point', title: overlayHeading(scope), step: overlayStepText(step), ref, animate: true, mode })
  if (step.action === 'click') await overlay(key, { op: 'pulse' })
}

/** Einstellung abgeschaltet: Overlays in offenen Fenstern entfernen. */
export async function removeOverlays(): Promise<void> {
  const d = getBrowserDriver()
  for (const key of [...overlayKeys]) {
    overlayKeys.delete(key)
    if (!d.has(key)) continue
    await d.evaluate(key, buildOverlayScript({ op: 'remove' }), 2_000).catch(() => {})
  }
}


/** Schemes without network access to the outside (content in memory or browser-internal). */
const OFFLINE_SCHEMES = new Set(['data:', 'blob:', 'about:', 'devtools:', 'chrome:', 'chrome-devtools:'])

/** With "Network: deny": may this request of a page go out anyway? Only local addresses and offline schemes. */
export function isOfflineRequestAllowed(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (OFFLINE_SCHEMES.has(u.protocol)) return true
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return false
  return !!u.host && isLocalSite(u.host)
}

/** Is the project set to "Network: deny"? Without readable permissions, yes as a precaution. */
function projectNetworkDenied(projectId: string): boolean {
  try {
    return getPermissions(projectId).network === 'deny'
  } catch {
    return true
  }
}

/** Project permissions "Network: deny" for a website? Without readable permissions, yes as a precaution. */
function networkDenied(projectId: string, site: string): boolean {
  if (isLocalSite(site)) return false
  return projectNetworkDenied(projectId)
}

const networkDeniedMessage = (site: string) =>
  `Network access is denied in this project (project permissions: network "deny"), so ${site} is not opened. ` +
  'Only local addresses (localhost, 127.0.0.1) work. Do not retry unless the user changes the project permissions.'

/** Asks via a decision card (once at a time per window and website) whether the website may be opened. */
export async function ensureSiteAllowed(scope: BrowserScope, site: string, url: string, signal?: AbortSignal): Promise<void> {
  // "Network: deny" takes precedence over all website permissions (even over "always allow")
  if (networkDenied(scope.projectId, site)) throw new BrowserToolError(networkDeniedMessage(site))
  const key = windowKeyOf(scope)
  const state = access.check(scope.projectId, key, site)
  if (state === 'allow') return
  if (state === 'deny') throw new BrowserToolError(`The user denied ${site}. Do not retry unless they ask for it.`)
  const askKey = `${key}|${site}`
  let p = pendingAsks.get(askKey)
  if (!p) {
    p = (async () => {
      const r = await requestDecisionAndWait(
        {
          projectId: scope.projectId,
          threadId: scope.threadId,
          kind: 'permission',
          question: askOpen(scope, site, clip(url, 120)),
          options: siteOptions(),
          meta: { browserSite: site, url, deniedBefore: access.wasDenied(key, site), card: { title: t('Open {site}', { site }), target: url } satisfies PermissionCardView }
        },
        signal
      )
      // Card cancelled because the run ended: not a denial by the user
      if (r.decision.status === 'cancelled') return
      const choice = siteChoiceFromAnswer(r.answer)
      if (choice === 'always') access.allowAlways(scope.projectId, key, site, scope.threadId ? `thread:${scope.threadId}` : 'coordinator')
      else if (choice === 'all') {
        rememberAllWebsites(scope.projectId)
        access.allowOnce(key, site)
        // Other threads may be waiting for the same kind of answer
        recheckOpenPermissionCards()
      } else if (choice === 'once') access.allowOnce(key, site)
      else access.denyForSession(key, site)
    })().finally(() => pendingAsks.delete(askKey))
    pendingAsks.set(askKey, p)
  }
  await p
  // The network may have been denied while the card was open
  if (networkDenied(scope.projectId, site)) throw new BrowserToolError(networkDeniedMessage(site))
  if (!access.isAllowed(scope.projectId, key, site)) throw new BrowserToolError(`The user denied ${site}.`)
}

/** Forms without a card: own switch, separate from opening websites. Without readable permissions, ask as a precaution. */
function formsAllowed(projectId: string): boolean {
  try {
    return effectivePermissions(projectId).webForms === 'allow'
  } catch {
    return false
  }
}

/** Extra card (submit form, fill in sign-in form), unless forms are allowed. Throws if denied. */
async function confirmExtra(scope: BrowserScope, question: string, allowLabel: string, meta: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  if (formsAllowed(scope.projectId)) return
  const r = await requestDecisionAndWait(
    { projectId: scope.projectId, threadId: scope.threadId, kind: 'permission', question, options: [allowLabel, t('Deny')], meta: { browserConfirm: true, ...meta } },
    signal
  )
  if (r.answer !== 'o1' && r.label !== allowLabel) throw new BrowserToolError('Denied by the user.')
}

function requireWindow(scope: BrowserScope): { key: string; page: PageState } {
  const key = windowKeyOf(scope)
  const d = getBrowserDriver()
  const page = d.has(key) ? d.state(key) : null
  if (!page) throw new BrowserToolError('No browser window open. Call browser_open with an address first.')
  const site = siteOf(page.url)
  if (site && networkDenied(scope.projectId, site)) throw new BrowserToolError(networkDeniedMessage(site))
  if (site && !access.isAllowed(scope.projectId, key, site))
    throw new BrowserToolError(`There is no permission for ${site}. Call browser_open with the address to ask.`)
  return { key, page }
}

function blockedNote(key: string): string {
  const b = getBrowserDriver().takeBlocked(key)
  if (!b) return ''
  const site = siteOf(b)
  return `\nNote: the page tried to navigate to ${b}${site ? ` (${site})` : ''}. That was blocked because there is no permission for this website. If needed, call browser_open with this address; the user will then be asked.`
}

const pageLine = (p: PageState) => `Page: ${p.title || '(untitled)'}\nAddress: ${p.url}`

export async function browserOpen(scope: BrowserScope, rawUrl: string, signal?: AbortSignal): Promise<string> {
  const target = parseTarget(rawUrl)
  const key = windowKeyOf(scope)
  await ensureSiteAllowed(scope, target.site, target.url, signal)
  const d = getBrowserDriver()
  let page: PageState
  try {
    page = await d.open(
      {
        key,
        projectId: scope.projectId,
        title: windowTitle(scope),
        isUrlAllowed: (u) => {
          if (u === 'about:blank') return true
          const s = siteOf(u)
          return !!s && !networkDenied(scope.projectId, s) && access.isAllowed(scope.projectId, key, s)
        },
        // Subresources: with "deny" only local (permissions are read per request, changes take effect immediately);
        // otherwise free as before – then only the page change is checked via card
        isRequestAllowed: (u) => !projectNetworkDenied(scope.projectId) || isOfflineRequestAllowed(u),
        isNetworkDenied: () => projectNetworkDenied(scope.projectId),
        onClosed: () => {
          overlayKeys.delete(key)
          endLive(key)
          access.endSession(key)
        }
      },
      target.url,
      TIMEOUTS.load
    )
  } catch (err) {
    const note = blockedNote(key)
    throw new BrowserToolError(`The page could not be loaded: ${err instanceof Error ? err.message : String(err)}${note}`)
  }
  const note = blockedNote(key)
  await overlayStatus(scope, key, { action: 'open' })
  recordBrowserActivity(scope, key, { action: 'open', url: page.url, title: page.title })
  return `${pageLine(page)}${note}\nUse browser_snapshot to read the content and controls.`
}

/** fullFields: names and values of controls uncut (only for callers that replace keys before passing the text on). */
export async function browserSnapshot(scope: BrowserScope, opts: { fullFields?: boolean } = {}): Promise<string> {
  const { key } = requireWindow(scope)
  await overlayStatus(scope, key, { action: 'snapshot' })
  const fields = opts.fullFields ? FULL_FIELD_LIMITS : FIELD_LIMITS
  const raw = sanitizeRawSnapshot(await getBrowserDriver().evaluate<unknown>(key, buildSnapshotScript(MAX_ELEMENTS, MAX_TEXT, fields), TIMEOUTS.script), fields)
  recordBrowserActivity(scope, key, { action: 'snapshot', url: raw.url, title: raw.title })
  return formatSnapshot(raw)
}

async function inspect(key: string, ref: string): Promise<ElementInfo> {
  if (!/^e\d+$/.test(ref)) throw new BrowserToolError(`"${ref}" is not a valid ref (e.g. e12). Refs are listed in browser_snapshot.`)
  const info = await getBrowserDriver().evaluate<ElementInfo>(key, buildElementScript(ref, 'inspect'), TIMEOUTS.script)
  if (!info?.found) throw new BrowserToolError(`Element ${ref} does not exist (anymore). Call browser_snapshot again.`)
  if (info.disabled) throw new BrowserToolError(`Element ${ref} ("${info.name ?? ''}") is disabled.`)
  return info
}

export async function browserClick(scope: BrowserScope, ref: string, signal?: AbortSignal): Promise<string> {
  const { key, page } = requireWindow(scope)
  const info = await inspect(key, ref)
  const label = info.name ? t('“{text}”', { text: clip(info.name, 60) }) : ref
  if (info.submits) {
    const site = siteOf(page.url) ?? page.url
    await confirmExtra(
      scope,
      askSubmit(scope, site, label, !!info.inLoginForm),
      t('Allow submitting'),
      {
        browserSite: site,
        url: page.url,
        ref,
        card: { title: info.inLoginForm ? t('Submit sign-in form on {site}', { site }) : t('Submit form on {site}', { site }), note: t('Button {label}', { label }) } satisfies PermissionCardView
      },
      signal
    )
  }
  const d = getBrowserDriver()
  const step: OverlayStep = { action: 'click', label }
  await overlayPoint(scope, key, ref, step)
  try {
    await d.evaluate(key, buildElementScript(ref, 'click'), TIMEOUTS.script)
  } catch (err) {
    // The click changed the page before the script could answer (Chrome): not an error, settle waits it out
    if (!/Inspected target navigated or closed/i.test(err instanceof Error ? err.message : String(err))) throw err
  }
  const after = await d.settle(key, TIMEOUTS.settle)
  // after a navigation the overlay isn't in the new page yet
  await overlayStatus(scope, key, step, false)
  const note = blockedNote(key)
  recordBrowserActivity(scope, key, { action: 'click', url: after.url, title: after.title, detail: label })
  return `Clicked: ${label}\n${pageLine(after)}${note}`
}

export async function browserType(scope: BrowserScope, ref: string, text: string, opts: { submit?: boolean } = {}, signal?: AbortSignal): Promise<string> {
  const { key, page } = requireWindow(scope)
  const info = await inspect(key, ref)
  const label = info.name ? t('“{text}”', { text: clip(info.name, 60) }) : ref
  if (info.sensitive)
    throw new BrowserToolError(
      `${label} is a password or payment field. ${PRODUCT_NAME} never types there. Ask the user to enter it themselves in the browser window.`
    )
  const d = getBrowserDriver()
  if (info.isSelect) {
    await overlayPoint(scope, key, ref, { action: 'select', label })
    const r = await d.evaluate<ElementInfo & { error?: string; selected?: string }>(key, buildElementScript(ref, 'select', text), TIMEOUTS.script)
    if (r?.error) throw new BrowserToolError(r.error)
    recordBrowserActivity(scope, key, { action: 'type', url: page.url, title: page.title, detail: `${label} = ${t('“{text}”', { text: clip(r?.selected ?? text, 40) })}` })
    return `Selected in ${label}: ${r?.selected ?? text}`
  }
  if (!info.editable) throw new BrowserToolError(`${label} is not an input field. Use browser_click for buttons and links.`)
  const site = siteOf(page.url) ?? page.url
  if (info.inLoginForm || opts.submit) {
    await confirmExtra(
      scope,
      askType(scope, site, label, info.inLoginForm ? (opts.submit ? 'login-submit' : 'login') : 'submit', clip(text, 60)),
      opts.submit ? t('Allow submitting') : t('Allow typing'),
      {
        browserSite: site,
        url: page.url,
        ref,
        card: {
          title: !info.inLoginForm ? t('Submit form on {site}', { site }) : opts.submit ? t('Fill in and submit sign-in form on {site}', { site }) : t('Type into sign-in form on {site}', { site }),
          note: t('Field {label}', { label }),
          // Text for a sign-in form stays off the card, as in the question
          ...(info.inLoginForm ? {} : { target: text })
        } satisfies PermissionCardView
      },
      signal
    )
  }
  await overlayPoint(scope, key, ref, { action: 'type', label })
  // Focus, check (focus still on the target, no password/payment field) and insert in one script
  const typed = await d.evaluate<ElementInfo>(key, buildElementScript(ref, 'type', text), TIMEOUTS.script)
  const guard = (r: ElementInfo | null | undefined) => {
    if (!r?.found) throw new BrowserToolError(`Element ${ref} does not exist (anymore). Call browser_snapshot again.`)
    if (r.sensitive) throw new BrowserToolError(`${label} is (now) a password or payment field. ${PRODUCT_NAME} never types there.`)
    if (!r.focused) throw new BrowserToolError(`Focus is not on ${label} (the page moved it). Nothing was typed; call browser_snapshot again.`)
  }
  guard(typed)
  if (!typed.inserted) {
    // Page doesn't support execCommand → keyboard input via Electron, focus rechecked immediately before
    guard(await d.evaluate<ElementInfo>(key, buildElementScript(ref, 'focus'), TIMEOUTS.script))
    await d.insertText(key, text)
  }
  let after = page
  if (opts.submit) {
    await d.pressEnter(key)
    after = await d.settle(key, TIMEOUTS.settle)
    await overlayStatus(scope, key, { action: 'type', label }, false)
  }
  const note = blockedNote(key)
  const detail = info.inLoginForm ? label : `${label} ← ${t('“{text}”', { text: clip(text, 40) })}`
  recordBrowserActivity(scope, key, { action: 'type', url: after.url, title: after.title, detail: opts.submit ? t('{detail}, submitted', { detail }) : detail })
  return `Typed into ${label}${opts.submit ? ' and submitted' : ''}.\n${pageLine(after)}${note}`
}

export async function browserScreenshot(scope: BrowserScope): Promise<{ text: string; pngBase64: string }> {
  const { key, page } = requireWindow(scope)
  await overlayStatus(scope, key, { action: 'screenshot' })
  // The image is for the agent: without cursor and status bar
  await overlay(key, { op: 'hide' })
  let shot
  try {
    shot = await getBrowserDriver().capture(key)
  } finally {
    await overlay(key, { op: 'show' })
  }
  recordBrowserActivity(scope, key, { action: 'screenshot', url: page.url, title: page.title, thumbnail: shot.thumbnailDataUrl })
  if (getLive(key)) updateLive(key, () => getLive(key)!, { addThumbnail: shot.thumbnailDataUrl })
  return { text: `Screenshot (${shot.width}×${shot.height}) of ${page.url}`, pngBase64: shot.pngBase64 }
}

export async function browserBack(scope: BrowserScope): Promise<string> {
  const { key } = requireWindow(scope)
  const page = await getBrowserDriver().goBack(key, TIMEOUTS.load)
  if (!page) return 'No previous entry in the history.'
  const site = siteOf(page.url)
  if (site && !access.isAllowed(scope.projectId, key, site)) {
    getBrowserDriver().close(key)
    throw new BrowserToolError(`Going back led to ${site} without permission; the window was closed.`)
  }
  await overlayStatus(scope, key, { action: 'back' })
  recordBrowserActivity(scope, key, { action: 'back', url: page.url, title: page.title })
  return `Back.\n${pageLine(page)}`
}

export function browserClose(scope: BrowserScope): string {
  const key = windowKeyOf(scope)
  const d = getBrowserDriver()
  if (!d.has(key)) return 'No browser window was open.'
  const page = d.state(key)
  d.close(key)
  overlayKeys.delete(key)
  endLive(key)
  access.endSession(key)
  recordBrowserActivity(scope, key, { action: 'close', url: page?.url ?? null, title: page?.title ?? null })
  return 'Browser window closed. One-time permissions have expired.'
}

/** Revoke a persistent permission (applies from the next window on; open windows keep their session). */
export function revokeSite(projectId: string, site: string): void {
  revokeGrant(projectId, site)
}
