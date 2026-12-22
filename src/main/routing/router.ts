// Router: decides purely functionally which harness gets a task.
// Order: explicit choice → rules of this project → global rules → default (Claude Code).
// If the first harness isn't available, the fallback order is used and the reason says so.
import type { HarnessId, HarnessInfo, RoutingResolution, RoutingRule } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { containsKeyword } from './classify'
import { t } from '@shared/i18n'

export const DEFAULT_HARNESS: HarnessId = 'claude-code'
/** Fallback order if a rule has none of its own or all candidates fail. */
// Grok hasn't been checked in a real run yet (nor the MCP connection via --plugin-dir, see harness/grok.ts):
// only on explicit choice or rule, never as automatic default or fallback.
export const DEFAULT_ORDER: HarnessId[] = HARNESS_IDS.filter((h) => h !== 'grok')
/** Detected rules below this certainty are ignored. */
export const MIN_DETECTED_CONFIDENCE = 0.4

export type UnavailableReason = 'not_installed' | 'not_logged_in' | 'limit' | 'offline' | 'error'
/** Availability per harness. If an entry is missing, the harness counts as available. */
export type HarnessAvailability = Partial<Record<HarnessId, { available: boolean; reason?: UnavailableReason; detail?: string }>>

export interface RouterInput {
  projectId: string
  prompt: string
  taskKind: string
  explicitHarness?: HarnessId
  explicitModel?: string
  /** For an explicit harness without model: take model/effort of the matching rule for this harness (harness switch,
   *  coordinator). From the UI, by contrast, "Standard" deliberately means the CLI's default model. */
  ruleModelForExplicit?: boolean
  /** Features of the task for rules with match.repo/folder/device/language. */
  repo?: string
  folder?: string
  device?: string
  language?: string
}

const REASON_TEXT: Record<UnavailableReason, string> = {
  not_installed: 'not installed',
  not_logged_in: 'not signed in',
  limit: 'at its limit',
  offline: 'offline',
  error: 'unreachable'
}

/** Derives availability from the HarnessInfos (limits are added separately). */
export function availabilityFromInfos(infos: HarnessInfo[], limited: HarnessId[] = []): HarnessAvailability {
  const out: HarnessAvailability = {}
  for (const i of infos) {
    if (i.status === 'not_installed' || !i.installed) out[i.id] = { available: false, reason: 'not_installed', detail: i.detail ?? undefined }
    else if (i.status === 'not_logged_in' || i.loggedIn === false) out[i.id] = { available: false, reason: 'not_logged_in', detail: i.detail ?? undefined }
    else if (i.status === 'error') out[i.id] = { available: false, reason: 'error', detail: i.detail ?? undefined }
    else out[i.id] = { available: true }
  }
  for (const h of limited) out[h] = { available: false, reason: 'limit' }
  return out
}

export function isAvailable(av: HarnessAvailability, h: HarnessId): boolean {
  return av[h]?.available !== false
}

export function unavailableText(av: HarnessAvailability, h: HarnessId): string {
  const r = av[h]?.reason
  return r ? t(REASON_TEXT[r], undefined, 'harness-state') : t('unavailable', undefined, 'harness-state')
}

export function ruleLabel(rule: Pick<RoutingRule, 'label' | 'taskKind'>): string {
  return rule.label?.trim() || t(TASK_KIND_LABELS[rule.taskKind] || rule.taskKind)
}

/** "von dir, 14× angewendet" or "erkannt, Sicherheit 70 %, neu". */
export function ruleProvenance(rule: RoutingRule): string {
  const parts: string[] = [rule.source === 'user' ? t('from you') : t('detected, confidence {percent} %', { percent: Math.round(rule.confidence * 100) })]
  if (!rule.projectId) parts.push(t('all projects'))
  parts.push(rule.appliedCount > 0 ? t('applied {count}×', { count: rule.appliedCount }) : t('new', undefined, 'rule'))
  return parts.join(', ')
}

/** Is the rule valid (active, sufficiently certain)? */
export function isRuleUsable(rule: RoutingRule): boolean {
  if (!rule.enabled) return false
  if (rule.source === 'detected' && rule.confidence < MIN_DETECTED_CONFIDENCE) return false
  return true
}

/** Does the rule match the task? Task type must be equal ('*' = any), every set feature must match. */
export function ruleMatches(rule: RoutingRule, input: RouterInput): boolean {
  if (rule.taskKind !== '*' && rule.taskKind !== input.taskKind) return false
  const m = rule.match ?? {}
  if (m.keywords?.length && !m.keywords.some((k) => containsKeyword(input.prompt, k))) return false
  const eq = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
  if (m.repo && !eq(m.repo, input.repo)) return false
  if (m.folder) {
    const f = m.folder.replace(/\/+$/, '')
    if (!input.folder || !(input.folder === f || input.folder.startsWith(f + '/'))) return false
  }
  if (m.device && !eq(m.device, input.device)) return false
  if (m.language && !eq(m.language, input.language)) return false
  return true
}

/** How specific a rule is: every set condition counts; '*' is the least specific. */
function specificity(rule: RoutingRule): number {
  const m = rule.match ?? {}
  let s = rule.taskKind === '*' ? 0 : 1
  for (const v of [m.keywords?.length ? 1 : 0, m.repo, m.folder, m.device, m.language]) if (v) s++
  return s
}

/** Best matching rule of a level: specific before general, yours before detected, more certain before less certain, newer before older. */
export function pickRule(rules: RoutingRule[], input: RouterInput): RoutingRule | null {
  const cands = rules.filter((r) => isRuleUsable(r) && ruleMatches(r, input))
  if (!cands.length) return null
  cands.sort(
    (a, b) =>
      specificity(b) - specificity(a) ||
      (a.source === 'user' ? 0 : 1) - (b.source === 'user' ? 0 : 1) ||
      b.confidence - a.confidence ||
      b.updatedAt.localeCompare(a.updatedAt)
  )
  return cands[0]
}

function uniq(list: HarnessId[]): HarnessId[] {
  return list.filter((h, i) => list.indexOf(h) === i)
}

/** First available harness from the chain; null if none is available. */
function firstAvailable(chain: HarnessId[], av: HarnessAvailability): HarnessId | null {
  return chain.find((h) => isAvailable(av, h)) ?? null
}

export function resolve(rules: RoutingRule[], input: RouterInput, availability: HarnessAvailability = {}): RoutingResolution {
  const L = (h: HarnessId) => HARNESS_LABELS[h] ?? h
  const kindLabel = t(TASK_KIND_LABELS[input.taskKind] ?? input.taskKind)

  // 1. Explicit choice in exactly this task
  if (input.explicitHarness) {
    const want = input.explicitHarness
    const fallback = DEFAULT_ORDER.filter((h) => h !== want)
    // Without a given model: model and effort of the matching rule that points to exactly this harness –
    // otherwise e.g. a switch to Claude would run with the expensive default model instead of your rule's model.
    const forWant = (rs: RoutingRule[]) => pickRule(rs.filter((r) => r.harness === want), input)
    const wantRule = input.explicitModel || !input.ruleModelForExplicit ? null : (forWant(rules.filter((r) => r.projectId === input.projectId)) ?? forWant(rules.filter((r) => r.projectId === null)))
    if (isAvailable(availability, want)) {
      return {
        harness: want,
        model: input.explicitModel ?? wantRule?.model ?? null,
        effort: wantRule?.effort ?? null,
        fallback,
        ruleId: null,
        taskKind: input.taskKind,
        reason: t('{harness} chosen because it was explicitly specified in this task', { harness: L(want) }),
        fallbackUsed: false
      }
    }
    // Only "limited" (state of the last report): an explicit wish is tried anyway – the limit may
    // have been lifted long ago (extra usage, window over). If it comes again, the fallback in the thread takes over.
    if (availability[want]?.reason === 'limit') {
      return {
        harness: want,
        model: input.explicitModel ?? wantRule?.model ?? null,
        effort: wantRule?.effort ?? null,
        fallback,
        ruleId: null,
        taskKind: input.taskKind,
        reason: t('{harness} chosen because it was explicitly specified in this task – at its limit according to the last report, if the limit hits again the fallback takes over', { harness: L(want) }),
        fallbackUsed: false
      }
    }
    const alt = firstAvailable(fallback, availability)
    if (alt) {
      return {
        harness: alt,
        model: null,
        effort: null,
        fallback: fallback.filter((h) => h !== alt),
        ruleId: null,
        taskKind: input.taskKind,
        reason: t('{harness} chosen because the specified {wanted} is {state}', { harness: L(alt), wanted: L(want), state: unavailableText(availability, want) }),
        fallbackUsed: true
      }
    }
    return noneAvailable(want, input, availability, t('explicitly specified'))
  }

  // 2. Rules of this project, 3. global rules
  const projectRules = rules.filter((r) => r.projectId === input.projectId)
  const globalRules = rules.filter((r) => r.projectId === null)
  const rule = pickRule(projectRules, input) ?? pickRule(globalRules, input)

  if (rule) {
    const chain = uniq([rule.harness, ...rule.fallback])
    const ruleText = t('rule ‚{rule}‘ ({provenance})', { rule: ruleLabel(rule), provenance: ruleProvenance(rule) })
    if (isAvailable(availability, rule.harness)) {
      return {
        harness: rule.harness,
        model: rule.model,
        effort: rule.effort,
        fallback: chain.slice(1),
        ruleId: rule.id,
        taskKind: input.taskKind,
        reason: t('{harness} chosen because of {rule}', { harness: L(rule.harness), rule: ruleText }),
        fallbackUsed: false
      }
    }
    // Fallback: first the rule's order, then the default
    const ext = uniq([...chain, ...DEFAULT_ORDER])
    const alt = firstAvailable(ext.slice(1), availability)
    if (alt) {
      const fromRule = chain.includes(alt)
      return {
        harness: alt,
        model: null,
        effort: null,
        fallback: ext.filter((h) => h !== alt && h !== rule.harness),
        ruleId: rule.id,
        taskKind: input.taskKind,
        reason: fromRule
          ? t('{harness} chosen because {wanted} is {state} – fallback according to {rule}', { harness: L(alt), wanted: L(rule.harness), state: unavailableText(availability, rule.harness), rule: ruleText })
          : t('{harness} chosen because {wanted} is {state} – default fallback for {rule}', { harness: L(alt), wanted: L(rule.harness), state: unavailableText(availability, rule.harness), rule: ruleText }),
        fallbackUsed: true
      }
    }
    return noneAvailable(rule.harness, input, availability, ruleText, rule)
  }

  // 4. Default
  if (isAvailable(availability, DEFAULT_HARNESS)) {
    return {
      harness: DEFAULT_HARNESS,
      model: null,
      effort: null,
      fallback: DEFAULT_ORDER.slice(1),
      ruleId: null,
      taskKind: input.taskKind,
      reason: t('{harness} chosen (default, no rule for {kind})', { harness: L(DEFAULT_HARNESS), kind: kindLabel }),
      fallbackUsed: false
    }
  }
  const alt = firstAvailable(DEFAULT_ORDER.slice(1), availability)
  if (alt) {
    return {
      harness: alt,
      model: null,
      effort: null,
      fallback: DEFAULT_ORDER.filter((h) => h !== alt && h !== DEFAULT_HARNESS),
      ruleId: null,
      taskKind: input.taskKind,
      reason: t('{harness} chosen because the default {wanted} is {state} (no rule for {kind})', { harness: L(alt), wanted: L(DEFAULT_HARNESS), state: unavailableText(availability, DEFAULT_HARNESS), kind: kindLabel }),
      fallbackUsed: true
    }
  }
  return noneAvailable(DEFAULT_HARNESS, input, availability, t('default', undefined, 'routing'))
}

/** Why the other harnesses fail, e.g. " (Claude Code im Limit, Gemini CLI nicht installiert)". */
function othersText(av: HarnessAvailability, h: HarnessId): string {
  const parts = (Object.keys(av) as HarnessId[]).filter((x) => x !== h && av[x]?.available === false).map((x) => `${HARNESS_LABELS[x]} ${unavailableText(av, x)}`)
  return parts.length ? ` (${parts.join(', ')})` : ''
}

/** No harness available: stay with the first choice and say so clearly. */
function noneAvailable(h: HarnessId, input: RouterInput, av: HarnessAvailability, why: string, rule?: RoutingRule): RoutingResolution {
  return {
    harness: h,
    model: rule?.model ?? input.explicitModel ?? null,
    effort: rule?.effort ?? null,
    fallback: [],
    ruleId: rule?.id ?? null,
    taskKind: input.taskKind,
    reason: t('{harness} chosen ({why}), although {state} – no other harness available{others}', { harness: HARNESS_LABELS[h], why, state: unavailableText(av, h), others: othersText(av, h) }),
    fallbackUsed: false
  }
}
