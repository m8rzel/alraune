// Input of model_loads: checked completely before anything is computed
import { z } from 'zod'
import { LOAD_CASES_MAX, MATERIALS, requiredOf, safetyOf, totalKg, type LoadCase, type LoadResult, type MaterialId } from '@shared/model-load'

const mm = z.number().finite().min(-5000).max(5000)
const vec = z.tuple([mm, mm, mm])
const direction = vec.refine((v) => Math.hypot(...v) > 1e-6, 'must not be 0, 0, 0')
const label = z.string().min(1).max(40)
const area = z
  .object({ at: vec.optional(), radius: z.number().positive().max(5000).optional(), min: vec.optional(), max: vec.optional(), facing: direction.optional() })
  .strict()
  .refine((a) => (a.at && a.radius && !a.min && !a.max) || (a.min && a.max && !a.at && !a.radius), 'needs either at and radius, or min and max')

export const loadsIn = z
  .array(
    z
      .object({
        name: z.string().min(1).max(30).describe('Tab, short, in the language of the user, e.g. "5 kg on the hook"'),
        part: z.string().optional().describe('Part that is computed; default: the first'),
        fixed: z.array(z.object({ label, area, slides: z.boolean().optional() }).strict()).min(1).max(8),
        loads: z.array(z.object({ label, area, kg: z.number().positive().max(100_000), direction: direction.optional() }).strict()).min(1).max(6),
        material: z
          .object({
            id: z.enum(Object.keys(MATERIALS) as [MaterialId, ...MaterialId[]]),
            print: z.object({ walls: z.number().int().min(1).max(50), infill: z.number().min(0).max(1), up: direction.optional() }).strict().optional(),
            temperature: z.number().min(-40).max(150).optional(),
            lasting: z.boolean().optional()
          })
          .strict(),
        sudden: z.boolean().optional(),
        required: z.number().min(1).max(20).optional()
      })
      .strict()
  )
  .max(LOAD_CASES_MAX)
  .refine((l) => new Set(l.map((c) => c.name)).size === l.length, 'names must be different')

export const asLoads = (l: z.infer<typeof loadsIn>): LoadCase[] => l as LoadCase[]

export const LOAD_GUIDE = `A case: {name, part?, fixed: [{label, area, slides?}], loads: [{label, area, kg, direction?}], material: {id, print?: {walls, infill, up?}, temperature?, lasting?}, sudden?, required?}.
- area is a piece of the surface in the coordinates of the model (mm): {at: [x,y,z], radius} or {min, max}, with facing: [x,y,z] only the surface that looks this way. fixed is where the part touches what holds it (screw holes and the face on the wall, the inside of a clip), not a whole half of the part; everything fixed counts as unbreakable. slides: held only across the surface.
- loads: weight in kg, direction default down [0,0,-1]. Put it where the thing really touches, and the lever is right.
- material id: ${Object.keys(MATERIALS).join(', ')}. For 3D prints always give print: walls, infill 0…1, up = direction in which the layers are stacked (default [0,0,1]); without print it counts as solid. temperature: the hottest in use (a car in summer 70, a window sill 45). lasting: true if the load stays for months.
- sudden: true for a jerk or something dropped in (counts double). required: safety factor, default 2; 3 or more if someone could get hurt.
- Ask the user for material or load only if they matter and cannot be guessed; otherwise assume the unfavorable and say so.
- Two or three cases are enough: the everyday load and the worst one that is likely. Name the assumptions to the user. The result is an estimate of the first crack or yielding, no proof: no buckling, no fatigue, no slipping of a clip, no defects of the print. If people depend on it (climbing, lifting, vehicles, child seats), say that it must not be released on this basis.`

const f = (x: number, d = 1): string => String(Math.round(x * 10 ** d) / 10 ** d)
const WHY = { pull: 'the material is pulled apart', press: 'the material is pressed together', layers: 'the printed layers are pulled apart' }
const NOTES = {
  thin: 'The wall there is only one or two cubes thick: rough values.',
  large: 'It bends so far that the computation is no longer exact.',
  rough: 'The computation did not become as exact as usual.'
}

/** What the agent reads about a case */
export function loadText(c: LoadCase & { result: LoadResult }): string {
  const { result: r } = c
  const s = safetyOf(r)
  const verdict = s >= requiredOf(c) ? 'expected to pass' : s >= 1 ? 'holds, but with too little reserve' : 'EXPECTED TO FAIL'
  return [
    `"${c.name}": safety factor ${Math.floor(s * 10 + 1e-6) / 10} (required ${f(requiredOf(c))}), ${verdict}. Applied ${f(totalKg(c), 2)} kg${c.sudden ? ', doubled for the jerk' : ''}, fails at about ${f(totalKg(c) * s, 1)} kg.`,
    `  Weak point at ${r.at.map((x) => f(x)).join(', ')}: ${WHY[r.kind]}, ${f(r.stress)} of ${f(r.strength)} MPa. Bends by ${f(r.bend, 2)} mm at most.`,
    ...r.notes.map((x) => `  ${NOTES[x]}`)
  ].join('\n')
}
