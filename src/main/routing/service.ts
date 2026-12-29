// Contract of the routing service. The routing module fills in the bodies; the signatures stay stable.
// Additionally: manage rules/suggestions (with events, routing document and chat cards).
import { basename } from 'node:path'
import type { HarnessId, RoutingDecision, RoutingResolution, RoutingRule, RoutingSuggestion } from '@shared/types'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { postMessage } from '../coordinator/chat'
import { syncRoutingDoc } from '../services/memory'
import { recordedRunAccount, resolveAccount } from '../harness/accounts'
import { availabilityForLocation, getHarnessAvailability, markHarnessLimited } from './availability'
import { savedRemoteHarnesses } from '../locations/remote-harness'
import { applyHarnessPolicy } from '../sync/harness-policy'
import { classifyTask } from './classify'
import { MIN_DETECTED_CONFIDENCE, resolve, ruleLabel } from './router'
import { t } from '@shared/i18n'

export interface ResolveInput {
  projectId: string
  prompt: string
  taskKind?: string
  /** Explicit choice of the user or coordinator in exactly this task. */
  explicitHarness?: HarnessId
  explicitModel?: string
  /** See RouterInput.ruleModelForExplicit. */
  ruleModelForExplicit?: boolean
}

/** From this many identical switches (same task type, same target harness) without a rule, a suggestion arises. */
export const SWITCHES_FOR_SUGGESTION = 3
/** Weakening of a detected rule per override. */
export const OVERRIDE_PENALTY = 0.15

const kindLabel = (k: string) => t(TASK_KIND_LABELS[k] ?? k)

/** Decides harness/model for a new thread (without storing). */
export async function resolveRouting(input: ResolveInput): Promise<RoutingResolution> {
  const repo = getRepo()
  const project = repo.getProject(input.projectId)
  const taskKind = input.taskKind?.trim() || classifyTask(input.prompt).taskKind
  // Organization policy "Erlaubte Harnesses": blocked ones count as unavailable for routing
  const availability = applyHarnessPolicy(
    availabilityForLocation(await getHarnessAvailability({ projectId: input.projectId }), project?.location, savedRemoteHarnesses(project?.id, project?.location)),
    repo,
    project?.id
  )
  let device: string | undefined
  try {
    device = getCtx().deviceName
  } catch {
    device = undefined
  }
  return resolve(
    repo.listRules(input.projectId),
    {
      projectId: input.projectId,
      prompt: input.prompt,
      taskKind,
      explicitHarness: input.explicitHarness,
      explicitModel: input.explicitModel,
      ruleModelForExplicit: input.ruleModelForExplicit,
      repo: project ? basename(project.path) : undefined,
      folder: project?.path,
      device
    },
    availability
  )
}

/** Stores the decision on the thread, increments the rule's count, writes events. */
export function recordRoutingDecision(threadId: string, projectId: string, res: RoutingResolution): RoutingDecision | null {
  const repo = getRepo()
  if (!repo.getThread(threadId)) return null
  const d = repo.addRoutingDecision({
    threadId,
    projectId,
    taskKind: res.taskKind,
    harness: res.harness,
    model: res.model,
    ruleId: res.ruleId,
    reason: res.reason,
    fallbackUsed: res.fallbackUsed
  })
  if (res.ruleId && repo.getRule(res.ruleId)) {
    repo.bumpRuleApplied(res.ruleId)
    repo.addEvent('rule.applied', { ruleId: res.ruleId, harness: res.harness, taskKind: res.taskKind, decisionId: d.id }, projectId, threadId)
  }
  if (res.fallbackUsed) {
    repo.addEvent('fallback.used', { harness: res.harness, ruleId: res.ruleId, reason: res.reason, decisionId: d.id }, projectId, threadId)
  }
  emitUi({ type: 'routing.updated', projectId })
  return d
}

/**
 * The user switched the harness in the thread. mode 'rule' creates a rule "Von dir",
 * 'once' only counts as an override (signal for suggestions).
 */
export function recordHarnessSwitch(threadId: string, to: HarnessId, mode: 'once' | 'rule'): void {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) return
  const projectId = thread.projectId
  const prev = repo.latestRoutingDecision(threadId)
  const from: HarnessId = prev?.harness ?? thread.harness
  if (from === to) return
  const taskKind = prev?.taskKind ?? thread.taskKind ?? 'other'

  // Count the override of the previous decision
  if (prev?.ruleId) {
    const rule = repo.getRule(prev.ruleId)
    if (rule) {
      const before = rule.confidence
      repo.bumpRuleOverridden(rule.id, rule.source === 'detected' ? -OVERRIDE_PENALTY : 0)
      const after = repo.getRule(rule.id)!
      repo.addEvent('rule.overridden', { ruleId: rule.id, from, to, confidence: after.confidence }, projectId, threadId)
      // Detected rule has become too weak → ask once whether it is still right
      if (rule.source === 'detected' && before >= MIN_DETECTED_CONFIDENCE && after.confidence < MIN_DETECTED_CONFIDENCE) {
        postMessage({
          projectId,
          role: 'coordinator',
          kind: 'routing_card',
          content: t('The rule ‚{rule}‘ ({kind} → {harness}) was overridden {count}× and no longer applies for now. Is it still right?', { rule: ruleLabel(after), kind: kindLabel(after.taskKind), harness: HARNESS_LABELS[after.harness], count: after.overriddenCount }),
          meta: { ruleId: rule.id, variant: 'weakened' }
        })
      }
    }
  }

  repo.addEvent('harness.switched', { from, to, taskKind, mode }, projectId, threadId)

  let ruleId: string | null = null
  if (mode === 'rule') {
    // Is there already a rule of yours for exactly this task type (without features) in this project? Then change it.
    const existing = repo
      .listRules(projectId)
      .find((r) => r.projectId === projectId && r.taskKind === taskKind && r.source === 'user' && !hasMatchFeatures(r))
    const rule = saveRule(
      {
        ...(existing ? { id: existing.id } : {}),
        projectId,
        taskKind,
        harness: to,
        fallback: [from],
        source: 'user',
        confidence: 1,
        enabled: true,
        label: existing?.label ?? kindLabel(taskKind),
        createdBy: 'user'
      },
      'user'
    )
    ruleId = rule.id
    postMessage({
      projectId,
      role: 'coordinator',
      kind: 'routing_card',
      content: t('Routing saved: {rule}', { rule: `${kindLabel(taskKind)} → ${HARNESS_LABELS[to]}` }),
      meta: { ruleId: rule.id, variant: 'saved' }
    })
  }

  repo.addRoutingDecision({
    threadId,
    projectId,
    taskKind,
    harness: to,
    model: null,
    ruleId,
    reason: mode === 'rule' ? t('{harness} chosen because you switched and saved it as a rule', { harness: HARNESS_LABELS[to] }) : t('{harness} chosen because you switched (this time only)', { harness: HARNESS_LABELS[to] }),
    fallbackUsed: false,
    overridden: true
  })

  if (mode === 'once') maybeSuggestFromSwitches(projectId, taskKind, to)
  emitUi({ type: 'routing.updated', projectId })
}

function hasMatchFeatures(r: RoutingRule): boolean {
  const m = r.match ?? {}
  return !!(m.keywords?.length || m.repo || m.folder || m.device || m.language)
}

/** From the 3rd identical switch for the same task type without a matching rule → suggestion (never silently a rule). */
function maybeSuggestFromSwitches(projectId: string, taskKind: string, to: HarnessId): RoutingSuggestion | null {
  const repo = getRepo()
  const switches = repo
    .listEvents({ projectId, type: 'harness.switched', limit: 1000 })
    .filter((e) => e.payload.taskKind === taskKind && e.payload.to === to)
  if (switches.length < SWITCHES_FOR_SUGGESTION) return null
  const hasRule = repo.listRules(projectId).some((r) => r.enabled && r.taskKind === taskKind && r.harness === to)
  if (hasRule) return null
  const known = repo
    .listSuggestions(projectId, 'all')
    .some((s) => s.projectId === projectId && s.rule.taskKind === taskKind && s.rule.harness === to && s.status !== 'accepted')
  if (known) return null
  const froms = [...new Set(switches.map((e) => e.payload.from as HarnessId))]
  return suggestRule(
    projectId,
    { taskKind, harness: to, fallback: froms.filter((h) => h !== to), match: {}, model: null, projectId, label: kindLabel(taskKind) },
    t('You switched to {harness} {count}× for {kind}.', { harness: HARNESS_LABELS[to], count: switches.length, kind: kindLabel(taskKind) })
  )
}

// ---------- Manage rules and suggestions ----------

function afterChange(projectId: string | null): void {
  const repo = getRepo()
  const ids = projectId ? [projectId] : repo.listProjects(true).map((p) => p.id)
  for (const id of ids) {
    try {
      syncRoutingDoc(id)
    } catch (err) {
      console.warn('[routing] Routing document not updated:', err)
    }
  }
  emitUi({ type: 'routing.updated', projectId })
}

/** Creates or changes a rule. actor: 'user' | 'coordinator' | 'system'. */
export function saveRule(rule: Partial<RoutingRule> & Pick<RoutingRule, 'taskKind' | 'harness'>, actor = 'user'): RoutingRule {
  const repo = getRepo()
  const before = rule.id ? repo.getRule(rule.id) : null
  const saved = repo.saveRule({
    ...rule,
    createdBy: before ? before.createdBy : (rule.createdBy ?? actor),
    match: normalizeMatch(rule.match ?? before?.match ?? {})
  })
  repo.addEvent(before ? 'rule.changed' : 'rule.created', { ruleId: saved.id, actor, taskKind: saved.taskKind, harness: saved.harness, before: before ?? undefined }, saved.projectId)
  // On a change of scope, update both levels
  if (before && before.projectId !== saved.projectId) afterChange(before.projectId)
  afterChange(saved.projectId)
  return saved
}

function normalizeMatch(m: RoutingRule['match']): RoutingRule['match'] {
  const out: RoutingRule['match'] = {}
  const kws = (m.keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  if (kws.length) out.keywords = [...new Set(kws)]
  for (const k of ['repo', 'folder', 'device', 'language'] as const) if (m[k]?.trim()) out[k] = m[k]!.trim()
  return out
}

export function deleteRule(ruleId: string, actor = 'user'): void {
  const repo = getRepo()
  const rule = repo.getRule(ruleId)
  if (!rule) return
  repo.deleteRule(ruleId)
  repo.addEvent('rule.deleted', { ruleId, actor, rule }, rule.projectId)
  afterChange(rule.projectId)
}

/** Creates a suggestion and shows the card "Mir ist aufgefallen …" in the project chat. */
export function suggestRule(projectId: string | null, rule: RoutingSuggestion['rule'], evidence: string, chatProjectId?: string): RoutingSuggestion {
  const repo = getRepo()
  const s = repo.createSuggestion(projectId, { ...rule, match: normalizeMatch(rule.match ?? {}), fallback: rule.fallback ?? [] }, evidence)
  repo.addEvent('suggestion.created', { suggestionId: s.id, rule: s.rule, evidence }, projectId)
  const target = projectId ?? chatProjectId
  if (target) {
    postMessage({
      projectId: target,
      role: 'coordinator',
      kind: 'routing_card',
      content: t('I noticed: {evidence} Save as a rule? {rule}', { evidence, rule: `${kindLabel(s.rule.taskKind)} → ${HARNESS_LABELS[s.rule.harness]}${s.rule.model ? ` · ${s.rule.model}` : ''}${s.rule.effort ? ` · ${t('Effort {effort}', { effort: s.rule.effort })}` : ''}` }),
      meta: { suggestionId: s.id, variant: 'suggestion' }
    })
  }
  emitUi({ type: 'routing.updated', projectId })
  return s
}

/** Only your yes turns a suggestion into a rule (origin "Erkannt"). */
export function acceptSuggestion(suggestionId: string): RoutingRule {
  const repo = getRepo()
  const s = repo.getSuggestion(suggestionId)
  if (!s) throw new Error(t('This suggestion no longer exists.'))
  if (s.status !== 'pending') throw new Error(t('The suggestion has already been decided.'))
  repo.setSuggestionStatus(s.id, 'accepted')
  repo.addEvent('suggestion.accepted', { suggestionId: s.id }, s.projectId)
  return saveRule(
    {
      projectId: s.rule.projectId ?? s.projectId,
      taskKind: s.rule.taskKind,
      harness: s.rule.harness,
      model: s.rule.model ?? null,
      effort: s.rule.effort ?? null,
      fallback: s.rule.fallback ?? [],
      match: s.rule.match ?? {},
      label: s.rule.label ?? null,
      source: 'detected',
      confidence: 0.7,
      enabled: true,
      createdBy: 'coordinator'
    },
    'user'
  )
}

export function rejectSuggestion(suggestionId: string): void {
  const repo = getRepo()
  const s = repo.getSuggestion(suggestionId)
  if (!s) return
  repo.setSuggestionStatus(s.id, 'rejected')
  repo.addEvent('suggestion.rejected', { suggestionId: s.id }, s.projectId)
  emitUi({ type: 'routing.updated', projectId: s.projectId })
}

export type RoutingSignal = 'success' | 'rework' | 'limit' | 'switch'

/** Feedback on a thread: success strengthens, rework weakens detected rules; limit blocks the harness temporarily. */
export function recordRoutingFeedback(threadId: string, signal: RoutingSignal, opts: { harness?: HarnessId; note?: string; resetsAt?: string } = {}): string {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error(t('Thread {id} does not exist', { id: threadId }))
  const dec = repo.latestRoutingDecision(threadId)
  repo.addEvent('routing.feedback', { signal, harness: opts.harness ?? thread.harness, note: opts.note, ruleId: dec?.ruleId }, thread.projectId, threadId)
  if (signal === 'switch' && opts.harness) {
    recordHarnessSwitch(threadId, opts.harness, 'once')
    return 'Switch counted.'
  }
  if (signal === 'limit') {
    const h = opts.harness ?? thread.harness
    // The account that ran, not the next one: the default may have changed since. Remote locations always use their own login.
    const ran = (repo.getProject(thread.projectId)?.location || 'local') === 'local' ? recordedRunAccount(threadId, h) : undefined
    markHarnessLimited(h, opts.resetsAt, ran ?? resolveAccount(h, { projectId: thread.projectId, threadId }).accountId)
    return `${HARNESS_LABELS[opts.harness ?? thread.harness]} is considered at its limit for now.`
  }
  const rule = dec?.ruleId ? repo.getRule(dec.ruleId) : null
  if (rule && rule.source === 'detected') {
    const delta = signal === 'success' ? 0.03 : -0.1
    const confidence = Math.max(0, Math.min(1, rule.confidence + delta))
    repo.saveRule({ ...rule, confidence })
    repo.addEvent('rule.changed', { ruleId: rule.id, actor: 'feedback', confidence }, rule.projectId)
    afterChange(rule.projectId)
    return `Rule '${ruleLabel(rule)}': confidence now ${Math.round(confidence * 100)} %.`
  }
  emitUi({ type: 'routing.updated', projectId: thread.projectId })
  return 'Feedback saved.'
}
