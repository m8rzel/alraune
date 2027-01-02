// Flow of a device handoff on the source – without Electron and without global context, so it is testable.
// pause → pack → transfer → target applies and resumes → source locks.
import { join } from 'node:path'
import type { HandoffChanges, HandoffStatus } from '@shared/ipc'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { describeWork, exportBundle } from './bundle'
import { currentRefs, HandoffChangesError, lostAtTarget, saveBaseline, type ReplaceOrder } from './changes'
import { formatBytes } from './files'
import { newTransferId } from './peer-server'
import { commitTransfer, fetchHello, fetchLock, fetchTargetState, sendBundle, type CommitResult, type SendResult } from './transfer'
import { INBOX_PROJECT_ID } from '@shared/types'
import { HANDOFF_PROTOCOL, PROJECT_HANDOFF_MIN_PROTOCOL } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'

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
  /** Device name for the lock ("now running on Mac mini"). */
  name: string
}

export interface HandoffOutcome {
  transfer: SendResult
  commit: CommitResult
  pausedThreadIds: string[]
}

export interface HandoffOptions {
  threadIds?: string[]
  /** States of the target the user has seen and wants replaced (HandoffChanges.states) */
  replace?: string[]
  /** The project's scheduled tasks change to that computer as well; otherwise they stay here and pause */
  moveSchedules?: boolean
  /** Nothing speaks against it, the handoff starts now. */
  onChecked?: () => void
}

/** Token for "goes ahead although the other device can't check" */
const UNCHECKED = 'unchecked'

/** What would be lost at the target. Reads only, nothing is paused. */
export async function checkTarget(
  deps: Pick<HandoffDeps, 'repo' | 'dataDir' | 'home' | 'deviceName' | 'excludeDirs' | 'signal'>,
  projectId: string,
  target: HandoffTarget,
  threadIds?: string[]
): Promise<{ state?: string; changes: HandoffChanges | null; order?: ReplaceOrder }> {
  try {
    const hello = await fetchHello(target.baseUrl, { signal: deps.signal, timeoutMs: 10_000 })
    if (!hello.checksChanges) {
      // Older version: only a project that is new there certainly replaces nothing
      const known = projectId === INBOX_PROJECT_ID || (await fetchLock(target.baseUrl, projectId, { signal: deps.signal, timeoutMs: 10_000 })).exists
      return { changes: known ? { device: target.name, states: [UNCHECKED], total: 0, top: [], noBackup: true, neededBytes: 0, unchecked: true } : null }
    }
    const data = describeWork({ ...deps, projectId, threadIds })
    const there = await fetchTargetState(target.baseUrl, data, { signal: deps.signal })
    const lost = await lostAtTarget(there, data.roots, target.name, (id) => deps.repo.getThread(id)?.title ?? null)
    return { state: there.state, changes: lost?.changes ?? null, order: lost?.order }
  } catch (e) {
    throw explainNetworkError(e, target.name)
  }
}

/**
 * opts.threadIds: only for "Ohne Projekt" (projectId = INBOX_PROJECT_ID) – these chats move and are locked
 * individually here; all other chats without a project keep running here normally.
 */
export async function performHandoff(deps: HandoffDeps, projectId: string, target: HandoffTarget, opts: HandoffOptions = {}): Promise<HandoffOutcome> {
  const { repo } = deps
  const scope = projectId === INBOX_PROJECT_ID ? [...new Set(opts.threadIds ?? [])] : null
  if (scope && !scope.length) throw new Error(t('No chats without a project selected'))
  const status = (phase: HandoffStatus['phase'], percent: number, detail: string | null = null) =>
    deps.onStatus?.({ projectId, phase, percent: Math.round(percent), targetDevice: target.name, detail })

  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  if (project.lockedByDevice) throw new Error(t('Project is running on {device} right now. Bring it back first', { device: project.lockedByDevice }))
  for (const id of scope ?? []) {
    const th = repo.getThread(id)
    if (!th || th.projectId !== INBOX_PROJECT_ID) throw new Error(t('Chat without a project not found'))
    if (th.lockedByDevice) throw new Error(t('“{title}” is running on {device} right now. Bring it back first', { title: th.title, device: th.lockedByDevice }))
  }

  // Up front: can the target store this state completely? Older versions silently dropped new tables.
  const hello = await fetchHello(target.baseUrl, { signal: deps.signal, timeoutMs: 10_000 }).catch((e: unknown) => {
    throw explainNetworkError(e, target.name)
  })
  const remoteProtocol = Number(hello.protocol ?? hello.version ?? 0)
  const needed = scope ? HANDOFF_PROTOCOL : PROJECT_HANDOFF_MIN_PROTOCOL
  if (!(remoteProtocol >= needed))
    throw new Error(
      t('{device} has an older version of {product}. Update it there and the handoff will work. Nothing changes here. (Protocol there v{remote}, needed v{needed})', { device: target.name, product: PRODUCT_NAME, remote: remoteProtocol || '?', needed })
    )

  // Up front: does the target have the project active and newer? (The target checks again on the offer; chats without a project per thread.)
  if (!scope) {
    const remote = await fetchLock(target.baseUrl, projectId, { signal: deps.signal, timeoutMs: 10_000 }).catch((e: unknown) => {
      throw explainNetworkError(e, target.name)
    })
    if (remote.exists && !remote.lockedByDevice && remote.updatedAt && remote.updatedAt > project.updatedAt)
      throw new Error(t('Conflict: {device} has the project active with a newer state', { device: target.name }))
  }

  // Up front as well: would something be lost there? Only with a confirmation, and before anything is paused.
  const check = await checkTarget(deps, projectId, target, scope ?? undefined)
  if (check.changes && !check.changes.states.every((s) => opts.replace?.includes(s))) throw new HandoffChangesError(check.changes)
  opts.onChecked?.()

  status('pausing', 2, scope ? t('Pausing running chats') : t('Pausing running threads'))
  const paused = deps.threads.running(projectId).filter((id) => !scope || scope.includes(id))
  try {
    for (const id of paused) await deps.threads.stop(id, { reason: t('Device handoff to {device}', { device: target.name }), forHandoff: true })

    status('packing', 8, t('Packing the work state'))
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
    const refs = currentRefs(bundle.data, bundle.manifest, (path) => join(bundle.data.roots.find((r) => path.startsWith(`${r.key}/`))!.sourcePath, path.slice(path.indexOf('/') + 1)))

    status('transferring', 15, tn(bundle.manifest.length, '{count} entry, {size}', '{count} entries, {size}', { size: formatBytes(bundle.totalBytes) }))
    const transferId = newTransferId()
    const transfer = await sendBundle({
      baseUrl: target.baseUrl,
      bundle,
      transferId,
      state: check.state,
      replace: check.order,
      chunkSize: deps.chunkSize,
      signal: deps.signal,
      onSent: deps.onSent,
      onProgress: (sent, total, detail) => status('transferring', 15 + (total ? (sent / total) * 75 : 75), detail)
    })

    status('importing', 92, t('{device} is importing the work state', { device: target.name }))
    const commit = await commitTransfer(target.baseUrl, projectId, transferId, { signal: deps.signal })

    // The state both devices have in common: what changes here from now on would be lost when the project comes back
    saveBaseline(deps.dataDir, bundle.data, bundle.manifest, refs)
    const at = nowIso()
    if (scope) for (const id of scope) repo.updateThread(id, { lockedByDevice: target.name, lockedAt: at })
    else repo.updateProject(projectId, { lockedByDevice: target.name, lockedAt: at })
    repo.addEvent('handoff.sent', { target: target.name, threads: paused, chats: scope ?? undefined, sentBytes: transfer.sentBytes, files: transfer.sentPaths.length, warnings: commit.warnings, backup: commit.backupPath ?? undefined }, projectId)
    const done = scope ? tn(scope.length, 'Chat is now running on {device}', '{count} chats are now running on {device}', { device: target.name }) : t('Now running on {device}', { device: target.name })
    status('done', 100, commit.backupPath ? `${done}. ${t('Backup of the replaced files on {device}: {path}', { device: target.name, path: commit.backupPath })}` : done)
    return { transfer, commit, pausedThreadIds: paused }
  } catch (raw) {
    const err = explainNetworkError(raw, target.name)
    // Failed: keep working here, restart paused threads
    for (const id of paused) await deps.threads.resume(id, t('Device handoff failed, continuing here')).catch(() => undefined)
    status('failed', 0, err.message)
    throw err
  }
}

/** Translate "fetch failed" (undici) into an understandable sentence; other errors unchanged. */
export function explainNetworkError(raw: unknown, targetName: string): Error {
  const err = raw instanceof Error ? raw : new Error(String(raw))
  if (err.name === 'TimeoutError') return new Error(t('{device} stopped responding (timeout). Everything keeps running here; a new attempt resumes the transfer.', { device: targetName }))
  if (!(err instanceof TypeError) || err.message !== 'fetch failed') return err
  const code = (err.cause as { code?: string } | undefined)?.code
  const what = code === 'ECONNREFUSED' ? t('{product} there is not reachable (anymore)', { product: PRODUCT_NAME }) : code ? t('Connection lost ({code})', { code }) : t('Connection lost')
  return new Error(t('Transfer to {device} interrupted: {reason}. Everything keeps running here; a new attempt resumes the transfer.', { device: targetName, reason: what }))
}
