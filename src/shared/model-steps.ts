// Building instructions of a 3D model: what is needed and the steps, plain data in the model page.
import type { ModelInfo, ModelSize, Vec3 } from './model3d'

export const STEPS_MAX = 24
export const NEEDS_MAX = 40
export const STEP_VIEWS = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'below'] as const
export type StepView = (typeof STEP_VIEWS)[number]

export interface ModelNeed {
  name: string
  /** "4", "200 g", "1 bottle" */
  amount?: string
  note?: string
}

export interface ModelStep {
  title: string
  text: string
  /** Names of the parts that are added in this step; none = only handwork on what is there */
  parts?: string[]
  /** Where the new parts come from: moved by this way in mm, seen from their place */
  from?: Vec3
  /** More new parts that come from another side at the same time */
  also?: { parts: string[]; from?: Vec3 }[]
  /** Work on single parts before they are built in (cutting, drilling): only these are shown */
  shows?: string[]
  view?: StepView
  /** Small things used here, e.g. "4× screw 4 × 40" */
  uses?: string[]
  /** What can go wrong or hurt */
  warning?: string
}

export interface ModelSteps {
  materials?: ModelNeed[]
  tools?: string[]
  /** Working time without waiting for printer or glue */
  minutes?: number
  steps: ModelStep[]
  /** Values of the sliders the texts were written for */
  sizes?: Record<string, number>
}

/** All parts a step adds, with their ways */
export const added = (s: ModelStep): { parts: string[]; from?: Vec3 }[] => [...(s.parts ? [{ parts: s.parts, from: s.from }] : []), ...(s.also ?? [])]

/**
 * "{Width}" in a text is the current value of that slider, "{Width - 36}" is computed from it, so the instructions stay right after
 * a change. Only numbers, labels, + - * / and brackets; null = not understood.
 */
function compute(formula: string, sizes: ModelSize[]): { value: number; unit: string } | null {
  let rest = formula
  let unit: string | null = null
  // Longer labels first, "Width" could be the beginning of "Width at the top"
  const labels = [...sizes].sort((a, b) => b.label.length - a.label.length)
  const skip = (): void => void (rest = rest.trimStart())
  const take = (c: string): boolean => (skip(), rest.startsWith(c) ? ((rest = rest.slice(c.length)), true) : false)
  const atom = (): number => {
    if (take('-')) return -atom()
    if (take('(')) {
      const v = sum()
      return take(')') ? v : NaN
    }
    skip()
    const s = labels.find((x) => rest.startsWith(x.label))
    if (s) {
      rest = rest.slice(s.label.length)
      unit ??= s.unit
      return s.value
    }
    const n = /^\d+(?:\.\d+)?/.exec(rest)?.[0]
    if (!n) return NaN
    rest = rest.slice(n.length)
    return Number(n)
  }
  const product = (): number => {
    let v = atom()
    for (;;)
      if (take('*')) v *= atom()
      else if (take('/')) v /= atom()
      else return v
  }
  const sum = (): number => {
    let v = product()
    for (;;)
      if (take('+')) v += product()
      else if (take('-')) v -= product()
      else return v
  }
  const value = sum()
  return rest.trim() || !Number.isFinite(value) || unit === null ? null : { value: Math.round(value * 10) / 10, unit }
}
const PLACE = /\{([^{}]{1,120})\}/g

export const fillSizes = (text: string, sizes: ModelSize[] = [], number = String as (n: number) => string): string =>
  text.replace(PLACE, (all, formula: string) => {
    const v = compute(formula, sizes)
    return v ? `${number(v.value)}${v.unit ? ` ${v.unit}` : ''}` : all
  })

const textsOf = (s: ModelStep): string => [s.title, s.text, s.warning ?? '', ...(s.uses ?? [])].join('\n')
const FIXED = /\d+(?:[.,]\d+)?\s*(?:mm|cm|m)\b/

/** The instructions were written for other sizes: which ones, or null if nothing has changed */
export function otherSizes(s: ModelSteps, sizes: ModelSize[] = []): { label: string; value: number; unit: string }[] | null {
  const out = sizes.flatMap((x) => (s.sizes?.[x.label] !== undefined && s.sizes[x.label] !== x.value ? [{ label: x.label, value: s.sizes[x.label], unit: x.unit }] : []))
  return out.length ? out : null
}
/** Sizes written as plain numbers do not follow the sliders */
export const hasFixedSizes = (s: ModelStep | ModelNeed): boolean => FIXED.test(('text' in s ? textsOf(s) : `${s.name} ${s.amount ?? ''} ${s.note ?? ''}`).replace(PLACE, ''))

/** Parts that are the same count together: "2× Side wall" */
export function partList(info: Pick<ModelInfo, 'parts'>): { name: string; count: number; size: Vec3; color: string }[] {
  const out: { name: string; count: number; size: Vec3; color: string }[] = []
  for (const p of info.parts) {
    const name = p.name.replace(/[\s#(-]*\d+\)?$/, '') || p.name
    // The same part may be turned, so the order of its sizes does not count
    const key = (s: Vec3): string => [...s].sort((a, b) => a - b).map((x) => x.toFixed(1)).join()
    const old = out.find((x) => x.name === name && key(x.size) === key(p.size))
    if (old) old.count++
    else out.push({ name, count: 1, size: p.size, color: p.color })
  }
  return out.map((x) => (x.count === 1 ? { ...x, name: info.parts.find((p) => p.size === x.size)?.name ?? x.name } : x))
}

/** What does not fit the parts of the model; errors stop saving, hints do not */
export function checkSteps(s: ModelSteps, info: Pick<ModelInfo, 'parts' | 'sizes'>): { errors: string[]; hints: string[] } {
  const names = new Set(info.parts.map((p) => p.name))
  const errors: string[] = []
  const hints: string[] = []
  const placed = new Map<string, string>()
  for (const x of s.steps) {
    for (const p of added(x).flatMap((y) => y.parts)) {
      if (!names.has(p)) errors.push(`"${x.title}": there is no part "${p}". Parts: ${[...names].join(', ')}`)
      else if (placed.has(p)) errors.push(`"${x.title}": "${p}" is already added in "${placed.get(p)}".`)
      else placed.set(p, x.title)
    }
    for (const p of x.shows ?? []) if (!names.has(p)) errors.push(`"${x.title}": there is no part "${p}". Parts: ${[...names].join(', ')}`)
    if (!placed.size && !x.shows?.length) hints.push(`"${x.title}": nothing is built in yet, name in shows the parts it is about.`)
    for (const [all, formula] of textsOf(x).matchAll(PLACE))
      if (!compute(formula, info.sizes ?? [])) errors.push(`"${x.title}": ${all} cannot be computed. Sliders: ${(info.sizes ?? []).map((y) => y.label).join(', ') || 'none'}; allowed are numbers, + - * / and brackets.`)
  }
  for (const m of s.materials ?? [])
    for (const [all, formula] of `${m.name} ${m.amount ?? ''} ${m.note ?? ''}`.matchAll(PLACE)) if (!compute(formula, info.sizes ?? [])) errors.push(`Material "${m.name}": ${all} cannot be computed.`)
  if (info.sizes?.length) {
    // Numbers that belong to the shape and would be wrong after the next change of a slider
    const shape = new Set([...info.sizes.map((y) => y.value), ...info.parts.flatMap((p) => p.size)].filter((n) => n >= 25).map((n) => String(Math.round(n * 10) / 10)))
    const plain = (t: string): string[] => [...t.replace(PLACE, '').matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0].replace(',', '.')).filter((n) => shape.has(n))
    for (const x of s.steps) {
      const found = [...new Set(plain(textsOf(x)))]
      if (found.length) hints.push(`"${x.title}": ${found.join(', ')} will be wrong once the user moves a slider. Write sizes that depend on a slider as a formula, e.g. {${info.sizes[0].label} - 36}, also positions of holes.`)
    }
    if ((s.materials ?? []).some(hasFixedSizes)) hints.push('Material with fixed lengths: write what depends on a slider as a formula too.')
  }
  const missing = [...names].filter((n) => !placed.has(n))
  if (names.size > 1 && missing.length) hints.push(`Not added in any step: ${missing.join(', ')}`)
  return { errors, hints }
}
