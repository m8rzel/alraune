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
  /** Texts with plain numbers that belong to these values: indexes of the steps, -1 = material */
  fixed?: number[]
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
  // "{Width} mm" is easily written although the unit comes by itself
  text.replace(/\{([^{}]{1,120})\}(\s*[a-zA-Z°]+)?/g, (all, formula: string, next = '') => {
    const v = compute(formula, sizes)
    if (!v) return all
    return `${number(v.value)}${v.unit && next.trim() !== v.unit ? ` ${v.unit}` : ''}${next}`
  })

const textsOf = (s: ModelStep): string => [s.title, s.text, s.warning ?? '', ...(s.uses ?? [])].join('\n')
/** Numbers of a text outside of formulas, without the size of a screw ("4 × 40") */
const numbers = (t: string): number[] => [...t.replace(PLACE, '').replace(/\b\d{1,2}(?:[.,]\d+)?\s*[×x]\s*\d+/g, '').replace(/\d+(?:[.,]\d+)?\s*(?:%|°|cm\b|kg\b|g\b|V\b|A\b|mA\b|min\b|h\b)/g, '').matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(',', '.')))
const needText = (m: ModelNeed): string => `${m.name} ${m.amount ?? ''} ${m.note ?? ''}`

/** Plain numbers that belong to the shape: they do not follow the sliders. Found when saving, because later the shape is another one. */
export function fixedSizes(s: ModelSteps, info: Pick<ModelInfo, 'parts' | 'sizes'>): { steps: number[][]; materials: number[] } {
  if (!info.sizes?.length) return { steps: s.steps.map(() => []), materials: [] }
  const materials = [...new Set((s.materials ?? []).flatMap((m) => numbers(needText(m))))].filter((n) => n >= 100)
  const shape = [...info.sizes.filter((y) => y.unit).map((y) => y.value), ...info.parts.flatMap((p) => p.size), ...materials].filter((n) => n >= 25)
  return { steps: s.steps.map((x) => [...new Set(numbers(textsOf(x)))].filter((n) => shape.some((y) => Math.abs(y - n) < 0.06))), materials }
}

/** Notes for which slider values the texts are right */
export function writtenFor(s: ModelSteps, info: Pick<ModelInfo, 'parts' | 'sizes'>): ModelSteps {
  if (!info.sizes) return s
  const { steps, materials } = fixedSizes(s, info)
  const fixed = [...(materials.length ? [-1] : []), ...steps.flatMap((n, i) => (n.length ? [i] : []))]
  return { ...s, sizes: Object.fromEntries(info.sizes.map((x) => [x.label, x.value])), ...(fixed.length ? { fixed } : {}) }
}

/** The instructions were written for other sizes: which ones, or null if nothing has changed */
export function otherSizes(s: ModelSteps, sizes: ModelSize[] = []): { label: string; value: number; unit: string }[] | null {
  const out = sizes.flatMap((x) => (s.sizes?.[x.label] !== undefined && s.sizes[x.label] !== x.value ? [{ label: x.label, value: s.sizes[x.label], unit: x.unit }] : []))
  return out.length ? out : null
}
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
    const fixed = fixedSizes(s, info)
    const example = `{${info.sizes[0].label} - 36}`
    fixed.steps.forEach((n, i) => n.length && hints.push(`"${s.steps[i].title}": ${n.join(', ')} will be wrong once the user moves a slider. Write sizes that depend on a slider as a formula, e.g. ${example}, also positions of holes.`))
    if (fixed.materials.length) hints.push(`Material: ${fixed.materials.join(', ')} will no longer be enough once the user moves a slider. Write needed lengths as a formula, e.g. {2 * (${info.sizes[0].label} - 36)}, and do not narrow the slider for the sake of a board.`)
  }
  const missing = [...names].filter((n) => !placed.has(n))
  if (names.size > 1 && missing.length) hints.push(`Not added in any step: ${missing.join(', ')}`)
  return { errors, hints }
}
