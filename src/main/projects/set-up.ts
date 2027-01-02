// New project on this computer, asked for from another one of the user's computers (handoff/peers.ts). The ID comes from there:
// asking again with the same one goes on waiting or returns the project, so a lost answer never leads to a second one.
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectSetUp } from '@shared/api/project-tools'
import type { Project } from '@shared/types'
import { t } from '@shared/i18n'
import type { Repo } from '../db/repo'
import type { createFolderTools } from './folders'

export interface SetUpDeps {
  repo: Repo
  folders: Pick<ReturnType<typeof createFolderTools>, 'add' | 'check'>
  /** Clones <repo> into a new folder in `parent` and returns it. After an abort nothing of it is left. */
  clone: (repo: string, parent: string, signal: AbortSignal) => Promise<string>
  changed: () => void
  /** Longest wait for one answer; the other computer then asks again */
  waitMs?: number
  /** Nobody asks anymore for this long: stop and clean up */
  leaseMs?: number
}

interface Job {
  target: string
  work: Promise<Project>
  abort: AbortController
  asking: number
  finished: boolean
  lease?: NodeJS.Timeout
}

const targetOf = (i: ProjectSetUp): string => JSON.stringify([i.path, i.repo ?? null])

export function createSetUps(deps: SetUpDeps) {
  const { repo, folders } = deps
  const waitMs = deps.waitMs ?? 15_000
  const leaseMs = deps.leaseMs ?? 60_000
  const jobs = new Map<string, Job>()
  /** Given up over there: a request that arrives late must not create it after all */
  const ended = new Set<string>()

  async function work(input: ProjectSetUp, signal: AbortSignal): Promise<Project> {
    const color = input.color ?? undefined
    if (!input.repo) return folders.add({ id: input.id, name: input.name ?? '', path: input.path, color, signal })
    const parent = await folders.check(input.path)
    signal.throwIfAborted()
    const path = await deps.clone(input.repo, parent, signal)
    // Nothing may wait between here and the row: a folder without its project would stay behind
    const p = repo.createProject({ id: input.id, name: input.repo.split('/')[1], path, color })
    repo.addEvent('project.created', { name: p.name, path: p.path, github: input.repo }, p.id)
    return p
  }

  function begin(input: ProjectSetUp): Job {
    const abort = new AbortController()
    const job: Job = { target: targetOf(input), abort, asking: 0, finished: false, work: work(input, abort.signal) }
    const done = (): void => {
      job.finished = true
      if (abort.signal.aborted && jobs.get(input.id) === job) jobs.delete(input.id)
    }
    job.work.then(() => (done(), deps.changed()), done)
    jobs.set(input.id, job)
    return job
  }

  /** null = still working on it, ask again */
  async function setUp(input: ProjectSetUp): Promise<Project | null> {
    // Only once: the user may try again with the same ID
    const assertWanted = (): void => {
      if (ended.delete(input.id)) throw new Error(t('This was canceled. Please try again.'))
    }
    assertWanted()
    const given = jobs.get(input.id)
    // Nobody had asked for a while, so it is being cleaned up: start over afterwards
    if (given?.abort.signal.aborted) {
      await given.work.catch(() => undefined)
      assertWanted()
    }
    const there = repo.getProject(input.id)
    if (there) {
      const at = await realpath(input.path).catch(() => input.path)
      if (there.path !== (input.repo ? join(at, input.repo.split('/')[1]) : at)) throw new Error(t('Invalid'))
      return there
    }
    const job = jobs.get(input.id) ?? begin(input)
    if (job.target !== targetOf(input)) throw new Error(t('Invalid'))
    job.asking++
    clearTimeout(job.lease)
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([job.work, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)))])
    } finally {
      clearTimeout(timer)
      job.asking--
      if (job.finished) {
        if (jobs.get(input.id) === job) jobs.delete(input.id)
      } else if (!job.asking) {
        job.lease = setTimeout(() => {
          job.abort.abort()
          if (job.finished && jobs.get(input.id) === job) jobs.delete(input.id)
        }, leaseMs)
        job.lease.unref?.()
      }
    }
  }

  /** The other computer wants to know for sure: stop what is still running and say whether the project exists. */
  async function settle(id: string): Promise<Project | null> {
    ended.add(id)
    const job = jobs.get(id)
    job?.abort.abort()
    await job?.work.catch(() => undefined)
    return repo.getProject(id)
  }

  return { setUp, settle }
}
