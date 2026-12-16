// Ablauf eines Gerätewechsels auf der Quelle – ohne Electron und ohne globalen Kontext, damit testbar.
// anhalten → packen → übertragen → Ziel spielt ein und setzt fort → Quelle sperrt.
import type { HandoffStatus } from '@shared/ipc'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { exportBundle } from './bundle'
import { newTransferId } from './peer-server'
import { commitTransfer, fetchLock, sendBundle, type CommitResult, type SendResult } from './transfer'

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

  // Vorab: Hat das Ziel das Projekt aktiv und neuer? (Das Ziel prüft beim Angebot noch einmal.)
  const remote = await fetchLock(target.baseUrl, projectId, { signal: deps.signal, timeoutMs: 10_000 })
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
  } catch (err) {
    // Fehlgeschlagen: hier weiterarbeiten, angehaltene Threads wieder anwerfen
    for (const id of paused) await deps.threads.resume(id, 'Gerätewechsel fehlgeschlagen, läuft hier weiter').catch(() => undefined)
    status('failed', 0, (err as Error).message)
    throw err
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
