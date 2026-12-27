// The answer of the builder window is untrusted: the model's code runs in the same page and could return anything.
import { z } from 'zod'
import { LOAD_CASES_MAX, type LoadCase, type LoadResult, type ModelLoads } from '@shared/model-load'
import { MODEL_MAX_PARTS, SIZES_MAX, type BuildAnswer } from '@shared/model3d'

const num = z.number().finite()
const vec = z.tuple([num, num, num])
const answer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(false), error: z.string().transform((s) => s.slice(0, 2000)) }),
  z.object({
    ok: z.literal(true),
    result: z.object({
      parts: z.array(z.object({ name: z.string().max(200), color: z.string().regex(/^#[0-9a-f]{6}$/), volume: num, area: num, size: vec, solids: num, valid: z.boolean(), bought: z.boolean().optional(), print: vec.optional() })).min(1).max(MODEL_MAX_PARTS),
      size: vec,
      min: vec,
      volume: num,
      area: num,
      warnings: z.array(z.string().max(1000)).max(200),
      sizes: z.array(z.object({ label: z.string().min(1).max(40), value: num, min: num, max: num, step: num.positive(), unit: z.string().max(6) })).max(SIZES_MAX),
      logs: z.array(z.string().max(1000)).max(100),
      // Checked by hand: a regular expression over many megabytes is slow
      data: z.string()
    })
  })
])

export function parseBuildAnswer(raw: unknown): BuildAnswer {
  const r = answer.safeParse(raw)
  if (!r.success || (r.data.ok && !isBase64(r.data.result.data))) return { ok: false, error: 'The build returned an unusable result.' }
  return r.data
}

const loads = z.object({
  results: z
    .array(
      z.object({
        case: z.number().int().min(0).max(LOAD_CASES_MAX - 1),
        part: z.string().max(200),
        result: z.object({
          peak: num, at: vec, kind: z.enum(['pull', 'press', 'layers']), stress: num, strength: num, bend: num, cubes: num, cube: num,
          notes: z.array(z.enum(['thin', 'large', 'rough'])).max(3), edge: num.positive(), points: z.number().int().positive(), offset: z.number().int().min(0)
        })
      })
    )
    .max(LOAD_CASES_MAX),
  data: z.string(),
  errors: z.array(z.string().transform((s) => s.slice(0, 1000))).max(LOAD_CASES_MAX)
})

/** The answer of the load tests, put together with the cases that were asked for */
export function parseLoadAnswer(raw: unknown, cases: LoadCase[]): (ModelLoads & { errors: string[] }) | null {
  const r = loads.safeParse(raw)
  if (!r.success) return null
  const { results, data, errors } = r.data
  if (results.length ? !isBase64(data) || results.some((x) => !cases[x.case]) : data) return null
  return { cases: results.map((x) => ({ ...cases[x.case], part: x.part, result: x.result as LoadResult })), data, errors }
}

function isBase64(s: string): boolean {
  const end = s.endsWith('==') ? s.length - 2 : s.endsWith('=') ? s.length - 1 : s.length
  if (!end) return false
  for (let i = 0; i < end; i++) {
    const c = s.charCodeAt(i)
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47)) return false
  }
  return true
}
