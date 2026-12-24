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
}

/** All parts a step adds, with their ways */
export const added = (s: ModelStep): { parts: string[]; from?: Vec3 }[] => [...(s.parts ? [{ parts: s.parts, from: s.from }] : []), ...(s.also ?? [])]

/** "{Width}" in a text is the current value of that slider, so the instructions stay right after a change */
export const fillSizes = (text: string, sizes: ModelSize[] = [], number = String as (n: number) => string): string =>
  text.replace(/\{([^{}]{1,40})\}/g, (all, label: string) => {
    const s = sizes.find((x) => x.label === label)
    return s ? `${number(s.value)}${s.unit ? ` ${s.unit}` : ''}` : all
  })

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
    for (const [, label] of `${x.title} ${x.text} ${x.warning ?? ''} ${(x.uses ?? []).join(' ')}`.matchAll(/\{([^{}]{1,40})\}/g))
      if (!info.sizes?.some((y) => y.label === label)) errors.push(`"${x.title}": there is no slider "${label}" for {${label}}.`)
  }
  const missing = [...names].filter((n) => !placed.has(n))
  if (names.size > 1 && missing.length) hints.push(`Not added in any step: ${missing.join(', ')}`)
  return { errors, hints }
}
