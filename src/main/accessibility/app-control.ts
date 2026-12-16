// App-Steuerung per macOS-Bedienungshilfen – nur Gerüst.
// Gebaut ist: Prüfen, ob die Berechtigung erteilt ist (ohne zu fragen), Status-Text, Rechte-Karte vor jeder Nutzung.
// NICHT gebaut: die eigentlichen Aktionen (Apps auflisten, Bedienbaum lesen, Knopf drücken). Sie werfen NotBuiltError.
// Ohne Electron: die Berechtigungsprüfung wird in registerBrowserIpc() gesetzt (setTrustCheck).
import type { AppControlStatus } from '@shared/api/browser'
import { getRepo } from '../context'
import { requestDecisionAndWait } from '../mcp/tools'

export class NotBuiltError extends Error {
  constructor(what: string) {
    super(`${what}: noch nicht gebaut. Die App-Steuerung per Bedienungshilfen ist bisher nur ein Gerüst.`)
  }
}

export class AppControlDenied extends Error {}

export const SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'

/** Prüft die Bedienungshilfen-Berechtigung. Muss OHNE Nachfrage prüfen (isTrustedAccessibilityClient(false)). */
export type TrustCheck = () => boolean

let trustCheck: TrustCheck | null = null
let platform: string = process.platform

export function setTrustCheck(fn: TrustCheck | null, plat: string = process.platform): void {
  trustCheck = fn
  platform = plat
}

/** Reine Auswertung, testbar. */
export function describeAppControl(input: { platform: string; trusted: boolean | null }): AppControlStatus {
  const supported = input.platform === 'darwin'
  const missing: string[] = []
  if (!supported) missing.push('App-Steuerung gibt es nur auf macOS.')
  else if (input.trusted === null) missing.push('Die Berechtigung lässt sich in dieser Umgebung nicht prüfen.')
  else if (!input.trusted)
    missing.push(
      'Leitstand hat keine Bedienungshilfen-Berechtigung. Der Nutzer muss sie selbst erteilen: Systemeinstellungen → Datenschutz & Sicherheit → Bedienungshilfen → Leitstand einschalten.'
    )
  missing.push('Die Aktionen (Apps auflisten, Bedienbaum lesen, Knöpfe drücken) sind noch nicht gebaut.')
  return { supported, trusted: supported && input.trusted === true, missing, actionsBuilt: false }
}

export function appControlStatus(): AppControlStatus {
  let trusted: boolean | null = null
  if (platform === 'darwin' && trustCheck) {
    try {
      trusted = trustCheck()
    } catch {
      trusted = null
    }
  }
  return describeAppControl({ platform, trusted })
}

export function formatAppControlStatus(s: AppControlStatus): string {
  const head = !s.supported ? 'App-Steuerung: nicht verfügbar.' : s.trusted ? 'App-Steuerung: Berechtigung erteilt.' : 'App-Steuerung: Berechtigung fehlt.'
  return [head, ...s.missing.map((m) => `- ${m}`)].join('\n')
}

// ---------- Schnittstelle der späteren Aktionen ----------

export interface AppInfo {
  name: string
  bundleId: string | null
  pid: number
}

export interface AxNode {
  /** Pfad zum Element, z. B. "0/3/1" (Kind-Indizes ab Fenster). */
  path: string
  role: string
  title: string | null
  value: string | null
  children: AxNode[]
}

export interface AppControlScope {
  projectId: string
  threadId: string | null
}

const threadAllowKey = (threadId: string, app: string) => `appControl.allow.${threadId}.${app.toLowerCase()}`

/**
 * Rechte-Karte vor jeder Nutzung: "Thread X will <App> steuern: <Aktion>". Antworten: einmal, für diesen Thread, ablehnen.
 * Prüft vorher die Bedienungshilfen-Berechtigung (ohne nachzufragen).
 */
export async function ensureAppControlAllowed(scope: AppControlScope, app: string, action: string, signal?: AbortSignal): Promise<void> {
  const status = appControlStatus()
  if (!status.supported || !status.trusted) throw new AppControlDenied(formatAppControlStatus(status))
  const repo = getRepo()
  if (scope.threadId && repo.getSetting<boolean>(threadAllowKey(scope.threadId, app), false)) return
  const t = scope.threadId ? repo.getThread(scope.threadId) : null
  const r = await requestDecisionAndWait(
    {
      projectId: scope.projectId,
      threadId: scope.threadId,
      kind: 'permission',
      question: `${t ? `Thread „${t.title}“` : 'Der Koordinator'} will die App „${app}“ steuern: ${action}`,
      options: ['Einmal erlauben', 'Für diesen Thread erlauben', 'Ablehnen'],
      meta: { appControl: true, app, action }
    },
    signal
  )
  if (r.answer === 'o2' && scope.threadId) repo.setSetting(threadAllowKey(scope.threadId, app), true)
  if (r.answer !== 'o1' && r.answer !== 'o2') throw new AppControlDenied('Vom Nutzer abgelehnt.')
}

export async function listApps(): Promise<AppInfo[]> {
  throw new NotBuiltError('list_apps')
}

export async function axTree(scope: AppControlScope, app: string, signal?: AbortSignal): Promise<AxNode> {
  await ensureAppControlAllowed(scope, app, 'Bedienelemente lesen', signal)
  throw new NotBuiltError('ax_tree')
}

export async function axPress(scope: AppControlScope, app: string, path: string, signal?: AbortSignal): Promise<void> {
  await ensureAppControlAllowed(scope, app, `Element ${path} drücken`, signal)
  throw new NotBuiltError('ax_press')
}
