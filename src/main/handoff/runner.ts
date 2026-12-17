// Ablauf eines Gerätewechsels auf der Quelle – ohne Electron und ohne globalen Kontext, damit testbar.
// anhalten → packen → übertragen → Ziel spielt ein und setzt fort → Quelle sperrt.
import type { HandoffStatus } from '@shared/ipc'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { exportBundle } from './bundle'
import { formatBytes } from './files'
import { newTransferId } from './peer-server'
import { commitTransfer, fetchHello, fetchLock, sendBundle, type CommitResult, type SendResult } from './transfer'
import { HANDOFF_PROTOCOL } from './types'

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

export async function performHandoff(deps: HandoffDeps, projectId: string, target: HandoffTarget): Promise<HandoffOutcome> {
  const { repo } = deps
  const status = (phase: HandoffStatus['phase'], percent: number, detail: string | null = null) =>
    deps.onStatus?.({ projectId, phase, percent: Math.round(percent), targetDevice: target.name, detail })

  const project = repo.getProject(projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
  if (project.lockedByDevice) throw new Error(`Projekt läuft gerade auf ${project.lockedByDevice} – erst zurückholen`)

  // Vorab: Kann das Ziel diesen Stand vollständig speichern? Ältere Versionen ließen neue Tabellen still fallen.
  const hello = await fetchHello(target.baseUrl, { signal: deps.signal, timeoutMs: 10_000 }).catch((e: unknown) => {
    throw explainNetworkError(e, target.name)
  })
  const remoteProtocol = Number(hello.protocol ?? hello.version ?? 0)
  if (!(remoteProtocol >= HANDOFF_PROTOCOL))
    throw new Error(
      `Leitstand auf ${target.name} ist zu alt für diesen Gerätewechsel (Protokoll v${remoteProtocol || '?'}, hier v${HANDOFF_PROTOCOL}). Bitte Leitstand dort zuerst aktualisieren – hier bleibt alles unverändert.`
    )

  // Vorab: Hat das Ziel das Projekt aktiv und neuer? (Das Ziel prüft beim Angebot noch einmal.)
  const remote = await fetchLock(target.baseUrl, projectId, { signal: deps.signal, timeoutMs: 10_000 }).catch((e: unknown) => {
    throw explainNetworkError(e, target.name)
  })
  if (remote.exists && !remote.lockedByDevice && remote.updatedAt && remote.updatedAt > project.updatedAt)
    throw new Error(`Konflikt: ${target.name} hat das Projekt aktiv und einen neueren Stand`)

  status('pausing', 2, 'Laufende Threads halten an')
  const paused = deps.threads.running(projectId)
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
      resumeThreadIds: paused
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

    repo.updateProject(projectId, { lockedByDevice: target.name, lockedAt: nowIso() })
    repo.addEvent('handoff.sent', { target: target.name, threads: paused, sentBytes: transfer.sentBytes, files: transfer.sentPaths.length, warnings: commit.warnings }, projectId)
    status('done', 100, `Läuft jetzt auf ${target.name}`)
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
  const what = code === 'ECONNREFUSED' ? 'Leitstand dort ist nicht (mehr) erreichbar' : code ? `Verbindung abgebrochen (${code})` : 'Verbindung abgebrochen'
  return new Error(`Übertragung zu ${targetName} unterbrochen: ${what}. Hier läuft alles weiter; ein neuer Versuch setzt die Übertragung fort.`)
}
