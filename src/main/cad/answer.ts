// The answer of the builder window is untrusted: the model's code runs in the same page and could return anything.
import { z } from 'zod'
import { MODEL_MAX_PARTS, type BuildAnswer } from '@shared/model3d'

const num = z.number().finite()
const vec = z.tuple([num, num, num])
const answer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(false), error: z.string().transform((s) => s.slice(0, 2000)) }),
  z.object({
    ok: z.literal(true),
    result: z.object({
      parts: z.array(z.object({ name: z.string().max(200), color: z.string().regex(/^#[0-9a-f]{6}$/), volume: num, area: num, size: vec, solids: num, valid: z.boolean() })).min(1).max(MODEL_MAX_PARTS),
      size: vec,
      min: vec,
      volume: num,
      area: num,
      warnings: z.array(z.string().max(1000)).max(200),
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

function isBase64(s: string): boolean {
  const end = s.endsWith('==') ? s.length - 2 : s.endsWith('=') ? s.length - 1 : s.length
  if (!end) return false
  for (let i = 0; i < end; i++) {
    const c = s.charCodeAt(i)
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47)) return false
  }
  return true
}
