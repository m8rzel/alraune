// Browser-Logik für die MCP-Werkzeuge: Website-Rechte, Extra-Karten für Formulare, Aktivitätskarten.
// Ohne Electron (das Fenster steckt hinter BrowserDriver), testbar mit einem Ersatz-Treiber.
import { getRepo } from '../context'
import { requestDecisionAndWait } from '../mcp/tools'
import { getPermissions } from '../permissions/store'
import { recordBrowserActivity } from './activity'
import { getBrowserDriver, type PageState } from './driver'
import { revokeGrant, sqliteGrantStore } from './grants-repo'
import { BrowserToolError, parseTarget, SiteAccess, siteChoiceFromAnswer, siteOf, SITE_OPTIONS } from './origins'
import { buildElementScript, buildSnapshotScript, formatSnapshot, sanitizeRawSnapshot, type ElementInfo } from './snapshot'
import { PRODUCT_NAME } from '@shared/brand'
import { BROWSER_OVERLAY_SETTING_KEY, normalizeOverlaySetting } from '@shared/browser-engine'
import type { LiveBrowserSession } from '@shared/extension-bridge'
import { HARNESS_LABELS } from '@shared/types'
import { endLive, getLive, setLiveField, updateLive } from './live'
import { buildOverlayScript, overlayStepText, overlayTitle, type OverlayCommand, type OverlayStep } from './overlay'

export interface BrowserScope {
  projectId: string
  threadId: string | null
}

export const TIMEOUTS = {
  load: 25_000,
  script: 8_000,
  settle: 5_000
}

/** Ein Fenster je Thread; ohne Thread-Bezug eins je Projekt. */
export const windowKeyOf = (scope: BrowserScope): string => scope.threadId ?? `project:${scope.projectId}`

const access = new SiteAccess(sqliteGrantStore)
const pendingAsks = new Map<string, Promise<void>>()

export function getSiteAccess(): SiteAccess {
  return access
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

function who(scope: BrowserScope): string {
  const t = scope.threadId ? getRepo().getThread(scope.threadId) : null
  return t ? `Thread „${t.title}“` : 'Der Koordinator'
}

function windowTitle(scope: BrowserScope): string {
  const t = scope.threadId ? getRepo().getThread(scope.threadId) : null
  const p = getRepo().getProject(scope.projectId)
  return `${PRODUCT_NAME}-Browser – ${t?.title ?? p?.name ?? 'Projekt'}`
}

// ── Zuschauen: Cursor und Statusleiste in der Seite (overlay.ts) ──────────────────────────────────────────────

/** Fenster, in denen gerade ein Overlay stehen kann (zum Entfernen beim Abschalten). */
const overlayKeys = new Set<string>()

export function overlayEnabled(): boolean {
  try {
    return normalizeOverlaySetting(getRepo().getSetting<unknown>(BROWSER_OVERLAY_SETTING_KEY, true))
  } catch {
    return false
  }
}

function overlayHeading(scope: BrowserScope): string {
  const t = scope.threadId ? getRepo().getThread(scope.threadId) : null
  return overlayTitle(t?.title ?? getRepo().getProject(scope.projectId)?.name ?? null)
}

/** Overlay-Befehl ausführen. Scheitert nie nach außen: das Zuschauen darf die Arbeit des Agenten nicht stören. */
async function overlay(key: string, cmd: OverlayCommand): Promise<void> {
  if (!overlayEnabled()) return
  overlayKeys.add(key)
  try {
    await getBrowserDriver().evaluate(key, buildOverlayScript(cmd), 1_500)
  } catch {
    /* Seite lädt gerade o. Ä. – nächster Schritt setzt es wieder ein */
  }
}

/**
 * Laufende Sitzung für Zuschauer außerhalb des Threads (Chrome-Erweiterung) nachführen: aktueller Schritt, Seite,
 * Thread-Zustand. `fresh` = neuer Schritt (sonst nur Seite/Zustand auffrischen, etwa nach einer Navigation).
 */
function liveStep(scope: BrowserScope, key: string, step: OverlayStep, fresh = true): void {
  try {
    const d = getBrowserDriver()
    const page = d.state(key)
    const t = scope.threadId ? getRepo().getThread(scope.threadId) : null
    const isNew = !getLive(key)
    updateLive(
      key,
      () => ({
        threadId: scope.threadId,
        projectId: scope.projectId,
        threadTitle: t?.title ?? getRepo().getProject(scope.projectId)?.name ?? 'Projekt',
        projectName: getRepo().getProject(scope.projectId)?.name ?? '',
        harness: t?.harness ? (HARNESS_LABELS[t.harness] ?? t.harness) : null,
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
        running: t ? t.status === 'running' : true,
        ...(fresh ? { addStep: { action: step.action, text: overlayStepText(step) } } : {})
      }
    )
    // Fenster-ID im Chrome (für die Tab-Gruppe der Erweiterung) einmal nachschlagen
    if (isNew && d.windowIdOf) void d.windowIdOf(key).then((id) => id !== null && setLiveField(key, { chromeWindowId: id }), () => {})
    if (isNew && d.tabMarkerOf) {
      const marker = d.tabMarkerOf(key)
      const engine = d.engineOf?.(key)
      setLiveField(key, { chromeTabMarker: marker, chromeOwnWindow: !!engine && engine !== 'builtin' && marker === null })
    }
  } catch {
    /* Zuschauen darf die Werkzeuge nie stören */
  }
}

const overlayStatus = (scope: BrowserScope, key: string, step: OverlayStep, fresh = true) => {
  liveStep(scope, key, step, fresh)
  return overlay(key, { op: 'status', title: overlayHeading(scope), step: overlayStepText(step) })
}

/** Cursor zum Element gleiten lassen (wartet die Bewegung ab), dann Klick-Puls, falls geklickt wird. */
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

/**
 * Lokale Adressen dieses Rechners (localhost, *.localhost, 127.x, ::1): kein Netzwerkzugriff nach draußen, deshalb auch
 * bei „Netzwerk: ablehnen“ erlaubt (eigener Dev-Server). Was eine lokale Seite selbst nachlädt (Bilder, Skripte, fetch,
 * XHR, WebSocket, Unterrahmen), prüft bei „ablehnen“ isOfflineRequestAllowed über session.webRequest (window.ts);
 * WebRTC (STUN/TURN) sperrt dort die Richtlinie „disable_non_proxied_udp“.
 * Bekannte Grenze: DNS-Vorabauflösung (dns-prefetch) und preconnect laufen an webRequest vorbei – eine Seite kann so
 * Namen auflösen lassen bzw. Verbindungen aufbauen (ohne Inhalt zu laden); damit sind DNS-Abfragen als Kanal nach
 * draußen nicht ausgeschlossen.
 */
export function isLocalSite(site: string): boolean {
  const host = (site.startsWith('[') ? site.slice(1, site.indexOf(']')) : site.replace(/:\d+$/, '')).toLowerCase()
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/** Schemata ohne Netzwerkzugriff nach draußen (Inhalt im Speicher oder Browser-intern). */
const OFFLINE_SCHEMES = new Set(['data:', 'blob:', 'about:', 'devtools:', 'chrome:', 'chrome-devtools:'])

/** Bei „Netzwerk: ablehnen“: darf diese Anfrage einer Seite trotzdem raus? Nur lokale Adressen und Offline-Schemata. */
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

/** Steht das Projekt auf „Netzwerk: ablehnen“? Ohne lesbare Rechte vorsichtshalber ja. */
function projectNetworkDenied(projectId: string): boolean {
  try {
    return getPermissions(projectId).network === 'deny'
  } catch {
    return true
  }
}

/** Projekt-Rechte „Netzwerk: ablehnen“ für eine Website? Ohne lesbare Rechte vorsichtshalber ja. */
function networkDenied(projectId: string, site: string): boolean {
  if (isLocalSite(site)) return false
  return projectNetworkDenied(projectId)
}

const networkDeniedMessage = (site: string) =>
  `Netzwerkzugriffe sind in diesem Projekt abgelehnt (Projekt-Rechte: Netzwerk „ablehnen“), deshalb wird ${site} nicht geöffnet. ` +
  'Nur lokale Adressen (localhost, 127.0.0.1) gehen. Nicht erneut versuchen, außer der Nutzer ändert die Projekt-Rechte.'

/** Fragt (einmal gleichzeitig je Fenster und Website) per Entscheidungskarte, ob die Website geöffnet werden darf. */
export async function ensureSiteAllowed(scope: BrowserScope, site: string, url: string, signal?: AbortSignal): Promise<void> {
  // „Netzwerk: ablehnen“ gilt vor allen Website-Erlaubnissen (auch vor „immer erlauben“)
  if (networkDenied(scope.projectId, site)) throw new BrowserToolError(networkDeniedMessage(site))
  const key = windowKeyOf(scope)
  const state = access.check(scope.projectId, key, site)
  if (state === 'allow') return
  if (state === 'deny') throw new BrowserToolError(`Der Nutzer hat ${site} abgelehnt. Nicht erneut versuchen, außer er bittet darum.`)
  const askKey = `${key}|${site}`
  let p = pendingAsks.get(askKey)
  if (!p) {
    p = (async () => {
      const r = await requestDecisionAndWait(
        {
          projectId: scope.projectId,
          threadId: scope.threadId,
          kind: 'permission',
          question: `${who(scope)} will ${site} öffnen (${clip(url, 120)}).`,
          options: [...SITE_OPTIONS],
          meta: { browserSite: site, url }
        },
        signal
      )
      const choice = siteChoiceFromAnswer(r.answer)
      if (choice === 'always') access.allowAlways(scope.projectId, key, site, scope.threadId ? `thread:${scope.threadId}` : 'coordinator')
      else if (choice === 'once') access.allowOnce(key, site)
      else access.denyForSession(key, site)
    })().finally(() => pendingAsks.delete(askKey))
    pendingAsks.set(askKey, p)
  }
  await p
  if (!access.isAllowed(scope.projectId, key, site)) throw new BrowserToolError(`Der Nutzer hat ${site} abgelehnt.`)
}

/** Extra-Karte (Formular absenden, Anmeldeformular ausfüllen). Wirft, wenn abgelehnt. */
async function confirmExtra(scope: BrowserScope, question: string, allowLabel: string, meta: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  const r = await requestDecisionAndWait(
    { projectId: scope.projectId, threadId: scope.threadId, kind: 'permission', question, options: [allowLabel, 'Ablehnen'], meta: { browserConfirm: true, ...meta } },
    signal
  )
  if (r.answer !== 'o1' && r.label !== allowLabel) throw new BrowserToolError('Vom Nutzer abgelehnt.')
}

function requireWindow(scope: BrowserScope): { key: string; page: PageState } {
  const key = windowKeyOf(scope)
  const d = getBrowserDriver()
  const page = d.has(key) ? d.state(key) : null
  if (!page) throw new BrowserToolError('Kein Browser-Fenster offen. Zuerst browser_open mit einer Adresse aufrufen.')
  const site = siteOf(page.url)
  if (site && networkDenied(scope.projectId, site)) throw new BrowserToolError(networkDeniedMessage(site))
  if (site && !access.isAllowed(scope.projectId, key, site))
    throw new BrowserToolError(`Für ${site} gibt es keine Erlaubnis. browser_open mit der Adresse aufrufen, um zu fragen.`)
  return { key, page }
}

function blockedNote(key: string): string {
  const b = getBrowserDriver().takeBlocked(key)
  if (!b) return ''
  const site = siteOf(b)
  return `\nHinweis: Die Seite wollte zu ${b} wechseln${site ? ` (${site})` : ''}. Das wurde blockiert, weil für diese Website keine Erlaubnis da ist. Bei Bedarf browser_open mit dieser Adresse aufrufen – dann wird der Nutzer gefragt.`
}

const pageLine = (p: PageState) => `Seite: ${p.title || '(ohne Titel)'}\nAdresse: ${p.url}`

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
        // Unterressourcen: bei „ablehnen“ nur lokal (Rechte werden je Anfrage gelesen, Änderungen wirken sofort);
        // sonst wie bisher frei – geprüft wird dann nur der Seitenwechsel per Karte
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
    throw new BrowserToolError(`Seite konnte nicht geladen werden: ${err instanceof Error ? err.message : String(err)}${note}`)
  }
  const note = blockedNote(key)
  await overlayStatus(scope, key, { action: 'open' })
  recordBrowserActivity(scope, key, { action: 'open', url: page.url, title: page.title })
  return `${pageLine(page)}${note}\nMit browser_snapshot den Inhalt und die Bedienelemente lesen.`
}

export async function browserSnapshot(scope: BrowserScope): Promise<string> {
  const { key } = requireWindow(scope)
  await overlayStatus(scope, key, { action: 'snapshot' })
  const raw = sanitizeRawSnapshot(await getBrowserDriver().evaluate<unknown>(key, buildSnapshotScript(), TIMEOUTS.script))
  recordBrowserActivity(scope, key, { action: 'snapshot', url: raw.url, title: raw.title })
  return formatSnapshot(raw)
}

async function inspect(key: string, ref: string): Promise<ElementInfo> {
  if (!/^e\d+$/.test(ref)) throw new BrowserToolError(`„${ref}“ ist keine gültige ref (z. B. e12). Refs stehen im browser_snapshot.`)
  const info = await getBrowserDriver().evaluate<ElementInfo>(key, buildElementScript(ref, 'inspect'), TIMEOUTS.script)
  if (!info?.found) throw new BrowserToolError(`Element ${ref} gibt es (nicht mehr). browser_snapshot erneut aufrufen.`)
  if (info.disabled) throw new BrowserToolError(`Element ${ref} („${info.name ?? ''}“) ist deaktiviert.`)
  return info
}

export async function browserClick(scope: BrowserScope, ref: string, signal?: AbortSignal): Promise<string> {
  const { key, page } = requireWindow(scope)
  const info = await inspect(key, ref)
  const label = info.name ? `„${clip(info.name, 60)}“` : ref
  if (info.submits) {
    const site = siteOf(page.url) ?? page.url
    await confirmExtra(
      scope,
      `${who(scope)} möchte auf ${site} ${info.inLoginForm ? 'ein Anmeldeformular' : 'ein Formular'} absenden (Knopf ${label}).`,
      'Absenden erlauben',
      { browserSite: site, url: page.url, ref },
      signal
    )
  }
  const d = getBrowserDriver()
  const step: OverlayStep = { action: 'click', label }
  await overlayPoint(scope, key, ref, step)
  try {
    await d.evaluate(key, buildElementScript(ref, 'click'), TIMEOUTS.script)
  } catch (err) {
    // Der Klick hat die Seite gewechselt, bevor das Skript antworten konnte (Chrome): kein Fehler, settle wartet ab
    if (!/Inspected target navigated or closed/i.test(err instanceof Error ? err.message : String(err))) throw err
  }
  const after = await d.settle(key, TIMEOUTS.settle)
  // nach einer Navigation steht das Overlay in der neuen Seite noch nicht
  await overlayStatus(scope, key, step, false)
  const note = blockedNote(key)
  recordBrowserActivity(scope, key, { action: 'click', url: after.url, title: after.title, detail: label })
  return `Geklickt: ${label}\n${pageLine(after)}${note}`
}

export async function browserType(scope: BrowserScope, ref: string, text: string, opts: { submit?: boolean } = {}, signal?: AbortSignal): Promise<string> {
  const { key, page } = requireWindow(scope)
  const info = await inspect(key, ref)
  const label = info.name ? `„${clip(info.name, 60)}“` : ref
  if (info.sensitive)
    throw new BrowserToolError(
      `${label} ist ein Passwort- oder Zahlungsfeld. Dort tippt ${PRODUCT_NAME} nie. Bitte den Nutzer, das selbst im Browser-Fenster einzugeben.`
    )
  const d = getBrowserDriver()
  if (info.isSelect) {
    await overlayPoint(scope, key, ref, { action: 'select', label })
    const r = await d.evaluate<ElementInfo & { error?: string; selected?: string }>(key, buildElementScript(ref, 'select', text), TIMEOUTS.script)
    if (r?.error) throw new BrowserToolError(r.error)
    recordBrowserActivity(scope, key, { action: 'type', url: page.url, title: page.title, detail: `${label} = „${clip(r?.selected ?? text, 40)}“` })
    return `Ausgewählt in ${label}: ${r?.selected ?? text}`
  }
  if (!info.editable) throw new BrowserToolError(`${label} ist kein Eingabefeld. Für Knöpfe und Links browser_click nutzen.`)
  const site = siteOf(page.url) ?? page.url
  if (info.inLoginForm || opts.submit) {
    const what = info.inLoginForm && opts.submit ? 'ein Anmeldeformular ausfüllen und absenden' : info.inLoginForm ? 'in ein Anmeldeformular tippen' : 'ein Formular absenden'
    await confirmExtra(
      scope,
      `${who(scope)} möchte auf ${site} ${what} (Feld ${label}${info.inLoginForm ? '' : `, Text „${clip(text, 60)}“`}).`,
      opts.submit ? 'Absenden erlauben' : 'Tippen erlauben',
      { browserSite: site, url: page.url, ref },
      signal
    )
  }
  await overlayPoint(scope, key, ref, { action: 'type', label })
  // Fokussieren, prüfen (Fokus noch auf dem Ziel, kein Passwort-/Zahlungsfeld) und einfügen in einem Skript
  const typed = await d.evaluate<ElementInfo>(key, buildElementScript(ref, 'type', text), TIMEOUTS.script)
  const guard = (r: ElementInfo | null | undefined) => {
    if (!r?.found) throw new BrowserToolError(`Element ${ref} gibt es (nicht mehr). browser_snapshot erneut aufrufen.`)
    if (r.sensitive) throw new BrowserToolError(`${label} ist (jetzt) ein Passwort- oder Zahlungsfeld. Dort tippt ${PRODUCT_NAME} nie.`)
    if (!r.focused) throw new BrowserToolError(`Der Fokus liegt nicht auf ${label} (die Seite hat ihn umgelenkt). Nichts eingetippt; browser_snapshot erneut aufrufen.`)
  }
  guard(typed)
  if (!typed.inserted) {
    // Seite unterstützt execCommand nicht → Tastatureingabe über Electron, Fokus unmittelbar davor erneut geprüft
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
  const detail = info.inLoginForm ? label : `${label} ← „${clip(text, 40)}“`
  recordBrowserActivity(scope, key, { action: 'type', url: after.url, title: after.title, detail: opts.submit ? `${detail}, abgeschickt` : detail })
  return `Eingetippt in ${label}${opts.submit ? ' und abgeschickt' : ''}.\n${pageLine(after)}${note}`
}

export async function browserScreenshot(scope: BrowserScope): Promise<{ text: string; pngBase64: string }> {
  const { key, page } = requireWindow(scope)
  await overlayStatus(scope, key, { action: 'screenshot' })
  // Das Bild ist für den Agenten: ohne Cursor und Statusleiste
  await overlay(key, { op: 'hide' })
  let shot
  try {
    shot = await getBrowserDriver().capture(key)
  } finally {
    await overlay(key, { op: 'show' })
  }
  recordBrowserActivity(scope, key, { action: 'screenshot', url: page.url, title: page.title, thumbnail: shot.thumbnailDataUrl })
  if (getLive(key)) updateLive(key, () => getLive(key)!, { addThumbnail: shot.thumbnailDataUrl })
  return { text: `Bildschirmfoto (${shot.width}×${shot.height}) von ${page.url}`, pngBase64: shot.pngBase64 }
}

export async function browserBack(scope: BrowserScope): Promise<string> {
  const { key } = requireWindow(scope)
  const page = await getBrowserDriver().goBack(key, TIMEOUTS.load)
  if (!page) return 'Kein vorheriger Eintrag im Verlauf.'
  const site = siteOf(page.url)
  if (site && !access.isAllowed(scope.projectId, key, site)) {
    getBrowserDriver().close(key)
    throw new BrowserToolError(`Zurück führte zu ${site} ohne Erlaubnis; das Fenster wurde geschlossen.`)
  }
  await overlayStatus(scope, key, { action: 'back' })
  recordBrowserActivity(scope, key, { action: 'back', url: page.url, title: page.title })
  return `Zurück.\n${pageLine(page)}`
}

export function browserClose(scope: BrowserScope): string {
  const key = windowKeyOf(scope)
  const d = getBrowserDriver()
  if (!d.has(key)) return 'Es war kein Browser-Fenster offen.'
  const page = d.state(key)
  d.close(key)
  overlayKeys.delete(key)
  endLive(key)
  access.endSession(key)
  recordBrowserActivity(scope, key, { action: 'close', url: page?.url ?? null, title: page?.title ?? null })
  return 'Browser-Fenster geschlossen. Einmal-Erlaubnisse sind damit verfallen.'
}

/** Dauerhafte Erlaubnis entziehen (gilt ab dem nächsten Fenster; offene Fenster behalten ihre Sitzung). */
export function revokeSite(projectId: string, site: string): void {
  revokeGrant(projectId, site)
}
