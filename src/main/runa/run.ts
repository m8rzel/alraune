// One model run of Runa: her own throwaway session, read-only and without the app's tools and connectors – like the
// coordinator's own report (coordinator/auto-reply.ts). She can only answer; everything that follows is done by service.ts.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId, type Project } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { t } from '@shared/i18n'
import { coordinatorChoiceFor, getCoordinatorDefault } from '../coordinator/coordinator'
import { getCtx, getRepo } from '../context'
import { resolveAccount, runAccount } from '../harness/accounts'
import { cachedHarnessFor, getAdapter } from '../harness/registry'
import type { HarnessEvent, HarnessRun } from '../harness/types'
import { harnessLimitedUntil, markHarnessLimited } from '../routing/availability'
import { harnessPolicyBlock } from '../sync/harness-policy'
import { getRunaSettings } from './store'

const RUN_TIMEOUT_MS = 6 * 60_000

/** '*' = conversation across all projects. */
export const OVERVIEW = '*'

const accountOf = (h: HarnessId, project: Project | null) => resolveAccount(h, { projectId: project?.id, local: true }).accountId

function usable(h: HarnessId, project: Project | null): boolean {
  const account = accountOf(h, project)
  const info = cachedHarnessFor(h, account)
  return !!info && harnessPickability(h, info).pickable && !harnessLimitedUntil(h, account) && !(project && harnessPolicyBlock(getRepo(), project.id, h))
}

/**
 * Order in which harnesses are tried: the fixed one from the settings, then another one than the one that did the work (a
 * second model misses the same spot less often), then the coordinator's.
 */
export function reviewerHarnesses(project: Project | null, worker: HarnessId | null, fixed: HarnessId | null): HarnessId[] {
  const own = project ? coordinatorChoiceFor(project).harness : getCoordinatorDefault().harness
  const other = worker ? HARNESS_IDS.filter((h) => h !== worker) : []
  const first = [...(fixed ? [fixed] : []), ...other].find((h) => h !== own && usable(h, project))
  // The coordinator's harness is always the fallback, also if the detection has not run yet
  return first && fixed !== own ? [first, own] : [own]
}

const running = new Map<string, { run: HarnessRun; stopped: boolean }>()

export function stopRun(key: string): void {
  const r = running.get(key)
  if (!r) return
  r.stopped = true
  void r.run.stop().catch(() => undefined)
}

export class RunaStopped extends Error {}

function workdir(project: Project | null): string {
  if (project && existsSync(project.path)) return project.path
  const dir = join(getCtx().dataDir, 'coordinator-cwd', (project?.id ?? 'runa').replace(/[^A-Za-z0-9_-]/g, '_'))
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Her own model for the fixed harness, else the coordinator's if it runs on the same harness, else the default of the CLI. */
export function modelFor(harness: HarnessId, project: Project | null): { model: string | null; effort: string | null } {
  const s = getRunaSettings()
  if (s.harness === harness && (s.model || s.effort)) return { model: s.model, effort: s.effort }
  const choice = project ? coordinatorChoiceFor(project) : getCoordinatorDefault()
  return choice.harness === harness ? { model: choice.model, effort: choice.effort } : { model: null, effort: null }
}

async function attempt(harness: HarnessId, project: Project | null, system: string, prompt: string): Promise<string> {
  const key = project?.id ?? OVERVIEW
  const account = accountOf(harness, project)
  const pick = harnessPickability(harness, cachedHarnessFor(harness, account))
  if (!pick.pickable) throw new Error(`${pick.reason}. ${pick.hint ?? ''}`.trim())
  const run = getAdapter(harness).start({
    threadId: `runa:${key}`,
    projectId: project?.id ?? 'runa',
    role: 'coordinator',
    location: { kind: 'local', cwd: workdir(project) },
    prompt,
    systemContext: system,
    skills: [],
    ...modelFor(harness, project),
    resumeSessionId: null,
    mcp: { url: '', token: '' },
    extraMcp: [],
    account: runAccount(harness, account)
  })
  const entry = { run, stopped: false }
  running.set(key, entry)
  const timer = setTimeout(() => void run.stop().catch(() => undefined), RUN_TIMEOUT_MS)
  let last = ''
  let result: { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null = null
  const errors: string[] = []
  let code: number | null = null
  try {
    for await (const e of run.events as AsyncIterable<HarnessEvent>) {
      if (e.type === 'text' && !e.partial) last = e.text
      else if (e.type === 'result') result = { text: e.text, isError: !!e.isError, costUsd: e.costUsd, inputTokens: e.inputTokens, outputTokens: e.outputTokens }
      else if (e.type === 'error') errors.push(e.message)
      else if (e.type === 'exit') code = e.code
      else if (e.type === 'limit') {
        errors.push(e.message)
        markHarnessLimited(harness, e.resetsAt, account)
      }
    }
  } finally {
    clearTimeout(timer)
    running.delete(key)
  }
  if (entry.stopped) throw new RunaStopped('stopped')
  const res = result as { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null
  const text = (res && !res.isError ? res.text.trim() : '') || (res?.isError ? '' : last.trim())
  if (!text) throw new Error([res?.isError ? res.text : '', ...errors].filter((x) => x?.trim()).join('; ') || t('{harness} exited with code {code}', { harness: HARNESS_LABELS[harness], code }))
  // Counted in the project's cost overview like the coordinator's own reports
  getRepo().addEvent('coordinator.auto', { runa: true, harness, costUsd: res?.costUsd, inputTokens: res?.inputTokens, outputTokens: res?.outputTokens }, project?.id ?? null)
  return text
}

/** Runs with the first harness that delivers something `parse` can use. */
export async function runRuna<T>(input: { project: Project | null; harnesses: HarnessId[]; system: string; prompt: string; parse: (raw: string) => T | null }): Promise<{ answer: T; harness: HarnessId }> {
  let error: Error | null = null
  for (const harness of input.harnesses) {
    try {
      const answer = input.parse(await attempt(harness, input.project, input.system, input.prompt))
      if (answer) return { answer, harness }
      error = new Error(t('The answer could not be read'))
    } catch (err) {
      if (err instanceof RunaStopped) throw err
      error = err as Error
      console.warn(`[runa] ${HARNESS_LABELS[harness]} did not answer:`, error.message)
    }
  }
  throw error ?? new Error(t('No harness is available'))
}
