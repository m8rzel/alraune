// Input of model_steps: building instructions, checked completely before anything goes into a page
import { z } from 'zod'
import { NEEDS_MAX, STEP_VIEWS, STEPS_MAX, type ModelSteps } from '@shared/model-steps'

const line = (max: number) => z.string().trim().min(1).max(max)
const mm = z.number().min(-2000).max(2000)

export const stepsIn = z.object({
  materials: z.array(z.object({ name: line(80), amount: line(60).optional().describe('e.g. "4" or "120 g"'), note: line(120).optional() })).max(NEEDS_MAX).optional().describe('What has to be bought or at hand besides the parts of the model: screws, glue, filament, boards. The parts themselves are listed automatically with their sizes. Needed lengths that depend on a slider as a formula with some spare, e.g. amount "{2 * (Width - 36) + 50}"'),
  tools: z.array(line(60)).max(20).optional(),
  minutes: z.number().int().min(1).max(10_000).optional().describe('Working time without waiting for printer or glue'),
  steps: z
    .array(
      z.object({
        title: line(70),
        text: line(700).describe('What to do, in the language of the user, short and concrete. {Label} becomes the current value of that slider with its unit (do not add mm), {Label - 36} is computed from it (+ - * / and brackets). Write every size and hole position that depends on a slider like this, otherwise it is wrong after the user has moved the slider'),
        parts: z.array(line(80)).max(60).optional().describe('Names of the parts added in this step'),
        from: z.tuple([mm, mm, mm]).optional().describe('The way the new parts come from, in mm, e.g. [0, 0, 60] = from above. They slide in from there'),
        also: z.array(z.object({ parts: z.array(line(80)).min(1).max(60), from: z.tuple([mm, mm, mm]).optional() })).max(6).optional().describe('More parts added in the same step that come from another side, e.g. screws from the left and from the right'),
        shows: z.array(line(80)).max(60).optional().describe('For work on single parts before they are built in (cutting, rounding, drilling): only these parts are in the picture. Leave out parts in that step'),
        view: z.enum(STEP_VIEWS).optional().describe('Default iso; below = from below at an angle'),
        uses: z.array(line(60)).max(8).optional().describe('Small things used here, e.g. "4× screw 4 × 40"'),
        warning: line(240).optional()
      })
    )
    .max(STEPS_MAX)
})

/** Tuples of zod and of our types are the same; checked here once instead of at every use */
export const asSteps = (v: z.infer<typeof stepsIn>): ModelSteps => v
