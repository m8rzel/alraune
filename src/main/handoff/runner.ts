// Ablauf eines Gerätewechsels auf der Quelle – ohne Electron und ohne globalen Kontext, damit testbar.
// anhalten → packen → übertragen → Ziel spielt ein und setzt fort → Quelle sperrt.
import type { HandoffStatus } from '@shared/ipc'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { exportBundle } from './bundle'
import { formatBytes } from './files'
import { newTransferId } from './peer-server'
import { commitTransfer, fetchHello, fetchLock, sendBundle, type CommitResult, type SendResult } from './transfer'
import { INBOX_PROJECT_ID } from '@shared/types'
import { HANDOFF_PROTOCOL, PROJECT_HANDOFF_MIN_PROTOCOL } from './types'
import { PRODUCT_NAME } from '@shared/brand'

export interface ThreadControl {
  running(projectId: string): string[]
  stop(threadId: string, opts: { reason: string; forHandoff: true }): Promise<void>
  resume(threadId: string, note?: string): Promise<void>
}

export interface HandoffDeps {
  repo: Repo
  dataDir: string
  home: string
  deviceName: string
  threads: ThreadControl
  excludeDirs?: string[]
  chunkSize?: number
  signal?: AbortSignal
  onStatus?: (s: HandoffStatus) => void
  onSent?: (info: { sha256s: string[]; bytes: number }) => void
}

export interface HandoffTarget {
  baseUrl: string
  /** Gerätename für die Sperre ("läuft jetzt auf Mac mini"). */
  name: string
}

export interface HandoffOutcome {
  transfer: SendResult
  commit: CommitResult
  pausedThreadIds: string[]
}

/**
 * opts.threadIds: nur bei „Ohne Projekt“ (projectId = INBOX_PROJECT_ID) – diese Chats ziehen um und werden hier
 * einzeln gesperrt; alle anderen Chats ohne Projekt laufen hier normal weiter.
 */
export async function performHandoff(deps: HandoffDeps, projectId: string, target: HandoffTarget, opts: { threadIds?: string[] } = {}): Promise<HandoffOutcome> {
  const { repo } = deps
  const scope = projectId === INBOX_PROJECT_ID ? [...new Set(opts.threadIds ?? [])] : null
  if (scope && !scope.length) throw new Error('Keine Chats ohne Projekt ausgewählt')
  const status = (phase: HandoffStatus['phase'], percent: number, detail: string | null = null) =>
    deps.onStatus?.({ projectId, phase, percent: Math.round(percent), targetDevice: target.name, detail })

  const project = repo.getProject(projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
  if (project.lockedByDevice) throw new Error(`Projekt läuft gerade auf ${project.lockedByDevice} – erst zurückholen`)
  for (const id of scope ?? []) {
    const t = repo.getThread(id)
    if (!t || t.projectId !== INBOX_PROJECT_ID) throw new Error('Chat ohne Projekt nicht gefunden')
    if (t.lockedByDevice) throw new Error(`„${t.title}“ läuft gerade auf ${t.lockedByDevice} – erst zurückholen`)
  }

  // Vorab: Kann das Ziel diesen Stand vollständig speichern? Ältere Versionen ließen neue Tabellen still fallen.
  const hello = await fetchHello(target.baseUrl, { signal: deps.signal, timeoutMs: 10_000 }).catch((e: unknown) => {
    throw explainNetworkError(e, target.name)
  })
  const remoteProtocol = Number(hello.protocol ?? hello.version ?? 0)
  // Ein Projektwechsel geht weiter zu v3-Geräten; Chats ohne Projekt brauchen dort v4
  const needed = scope ? HANDOFF_PROTOCOL : PROJECT_HANDOFF_MIN_PROTOCOL
  if (!(remoteProtocol >= needed))
    throw new Error(
      `${PRODUCT_NAME} auf ${target.name} ist zu alt für diesen Gerätewechsel (Protokoll v${remoteProtocol || '?'}, nötig v${needed}${scope ? ' für Chats ohne Projekt' : ''}). Bitte ${PRODUCT_NAME} dort zuerst aktualisieren – hier bleibt alles unverändert.`
    )

  // Vorab: Hat das Ziel das Projekt aktiv und neuer? (Das Ziel prüft beim Angebot noch einmal; Chats ohne Projekt je Thread.)
  if (!scope) {
    const remote = await fetchLock(target.baseUrl, projectId, { signal: deps.signal, timeoutMs: 10_000 }).catch((e: unknown) => {
      throw explainNetworkError(e, target.name)
    })
    if (remote.exists && !remote.lockedByDevice && remote.updatedAt && remote.updatedAt > project.updatedAt)
      throw new Error(`Konflikt: ${target.name} hat das Projekt aktiv und einen neueren Stand`)
  }

  status('pausing', 2, scope ? 'Laufende Chats halten an' : 'Laufende Threads halten an')
  const paused = deps.threads.running(projectId).filter((id) => !scope || scope.includes(id))
  try {
    for (const id of paused) await deps.threads.stop(id, { reason: `Gerätewechsel zu ${target.name}`, forHandoff: true })

    status('packing', 8, 'Arbeitsstand wird gepackt')
    const bundle = await exportBundle({
      repo,
      projectId,
      dataDir: deps.dataDir,
      home: deps.home,
      deviceName: deps.deviceName,
      excludeDirs: deps.excludeDirs,
      resumeThreadIds: paused,
      ...(scope ? { threadIds: scope } : {})
    })

    status('transferring', 15, `${bundle.manifest.length} Einträge, ${formatBytes(bundle.totalBytes)}`)
    const transferId = newTransferId()
    const transfer = await sendBundle({
      baseUrl: target.baseUrl,
      bundle,
      transferId,
      chunkSize: deps.chunkSize,
      signal: deps.signal,
      onSent: deps.onSent,
      onProgress: (sent, total, detail) => status('transferring', 15 + (total ? (sent / total) * 75 : 75), detail)
    })

    status('importing', 92, `${target.name} spielt den Stand ein`)
    const commit = await commitTransfer(target.baseUrl, projectId, transferId, { signal: deps.signal })

    const at = nowIso()
    if (scope) for (const id of scope) repo.updateThread(id, { lockedByDevice: target.name, lockedAt: at })
    else repo.updateProject(projectId, { lockedByDevice: target.name, lockedAt: at })
    repo.addEvent('handoff.sent', { target: target.name, threads: paused, chats: scope ?? undefined, sentBytes: transfer.sentBytes, files: transfer.sentPaths.length, warnings: commit.warnings }, projectId)
    status('done', 100, scope ? `${scope.length === 1 ? 'Chat läuft' : `${scope.length} Chats laufen`} jetzt auf ${target.name}` : `Läuft jetzt auf ${target.name}`)
    return { transfer, commit, pausedThreadIds: paused }
  } catch (raw) {
    const err = explainNetworkError(raw, target.name)
    // Fehlgeschlagen: hier weiterarbeiten, angehaltene Threads wieder anwerfen
    for (const id of paused) await deps.threads.resume(id, 'Gerätewechsel fehlgeschlagen, läuft hier weiter').catch(() => undefined)
    status('failed', 0, err.message)
    throw err
  }
}

/** „fetch failed“ (undici) in einen verständlichen Satz übersetzen; andere Fehler unverändert. */
export function explainNetworkError(raw: unknown, targetName: string): Error {
  const err = raw instanceof Error ? raw : new Error(String(raw))
  if (err.name === 'TimeoutError') return new Error(`${targetName} antwortet nicht mehr (Zeitüberschreitung). Hier läuft alles weiter; ein neuer Versuch setzt die Übertragung fort.`)
  if (!(err instanceof TypeError) || err.message !== 'fetch failed') return err
  const code = (err.cause as { code?: string } | undefined)?.code
  const what = code === 'ECONNREFUSED' ? `${PRODUCT_NAME} dort ist nicht (mehr) erreichbar` : code ? `Verbindung abgebrochen (${code})` : 'Verbindung abgebrochen'
  return new Error(`Übertragung zu ${targetName} unterbrochen: ${what}. Hier läuft alles weiter; ein neuer Versuch setzt die Übertragung fort.`)
}
