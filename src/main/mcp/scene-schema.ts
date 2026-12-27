// Input of model_scenes: checked completely before anything goes into a page
import { z } from 'zod'
import { ACTIONS_MAX, OBJECTS_MAX, PROPS, ROOMS, SCENES_MAX, type ModelScene, type PropName } from '@shared/model-scene'

const REACH = 6000
const mm = z.number().min(-REACH).max(REACH)
const point = z.tuple([mm, mm, mm])
const angles = z.tuple([z.number(), z.number(), z.number()]).describe('Degrees around x, then y, then z')
const name = z.string().trim().min(1).max(60)
const color = z.string().regex(/^#[0-9a-f]{6}$/i, 'Color as #rrggbb')
const length = z.number().min(0.5).max(3000)
const direction = z.tuple([z.number(), z.number(), z.number()]).refine((d) => Math.hypot(...d) > 1e-6, 'The direction must not be 0, 0, 0')

const SIZES: Partial<Record<PropName, number>> = { box: 3, board: 3, book: 3, phone: 3, rod: 2, ball: 1 }
const SHAPE_SIZES = { box: 3, sphere: 1, cylinder: 2, capsule: 2, ring: 2 }

const shape = z
  .object({
    type: z.enum(['box', 'sphere', 'cylinder', 'capsule', 'ring']),
    size: z.array(length).min(1).max(3).describe('box: width x, depth y, height z; sphere: diameter; cylinder, capsule: diameter, length (along z); ring: middle diameter, thickness (lies flat, axis z)'),
    at: point.optional().describe('Its middle, from the origin of the object'),
    turn: angles.optional(),
    color: color.optional()
  })
  .superRefine((s, c) => {
    if (s.size.length !== SHAPE_SIZES[s.type]) c.addIssue({ code: 'custom', message: `${s.type} needs ${SHAPE_SIZES[s.type]} number(s) in size` })
  })

const object = z
  .object({
    name: name.describe('In the language of the user'),
    prop: z.enum(PROPS),
    at: point.describe('Where its origin is in the room'),
    turn: angles.optional(),
    size: z.array(length).min(1).max(3).optional().describe('box, board, book, phone: width, depth, height; rod: diameter, length; ball: diameter'),
    mass: z.number().min(0.001).max(200).optional().describe('kg'),
    color: color.optional(),
    fixed: z.boolean().optional().describe('Does not move (a pipe, a shelf)'),
    shapes: z.array(shape).min(1).max(12).optional().describe('Only for custom: put together from simple shapes')
  })
  .superRefine((o, c) => {
    if ((o.prop === 'custom') !== !!o.shapes) c.addIssue({ code: 'custom', message: `"${o.name}": shapes belong to prop "custom", and only there` })
    if (o.size && o.size.length !== SIZES[o.prop]) c.addIssue({ code: 'custom', message: SIZES[o.prop] ? `"${o.name}": ${o.prop} needs ${SIZES[o.prop]} number(s) in size` : `"${o.name}": the size of ${o.prop} is fixed` })
  })

const base = { label: z.string().trim().min(1).max(40).describe('Text of the button, in the language of the user'), target: name.describe('Name of the part or object') }
const motion = {
  by: point.optional().describe('Way along x, y, z'),
  axis: direction.optional().describe('Direction of the axis it turns around'),
  at: point.optional().describe('A point on that axis, in the room'),
  angle: z.number().min(-3600).max(3600).optional().describe('Degrees, right-handed around the axis')
}
const moves = (m: { by?: unknown; axis?: unknown; at?: unknown; angle?: unknown }): boolean => (!!m.by || !!m.axis) && !!m.axis === !!m.at && !!m.axis === (m.angle !== undefined)
const MOVES = 'A move needs by, or axis with at and angle, or both'

const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('push'), ...base, direction, strength: z.enum(['light', 'medium', 'strong']).optional() }),
  z.object({
    type: z.literal('place'),
    ...base,
    from: point.describe('Where the hand holds it when it is off, as an offset to its place'),
    turn: angles.optional().describe('Extra turn while it is off'),
    via: z.array(point).max(4).optional().describe('Offsets on the way, e.g. straight in front of the pipe'),
    back: z.string().trim().min(1).max(40).optional().describe('Text of the button that takes it off again'),
    start: z.enum(['away', 'placed']).optional().describe("Where it is at the beginning, default placed. 'away' if the first thing the user does is to put it on; other actions with the same target then belong into another scene"),
    hand_from: direction.optional().describe('Direction from the thing to the arm, default from the front left; to things from the right'),
    hand_at: point.optional().describe('Where the hand holds it, from the origin of the target; default: the loop, or the surface facing the arm')
  }),
  z.object({
    type: z.literal('move').describe('A hinge, drawer, slider, screw or crank: the hand moves the part and lets go; free things in or on it go along'),
    ...base,
    ...motion,
    back: z.string().trim().min(1).max(40).optional().describe('Text of the button that moves it back'),
    hand_at: point.optional().describe('Only if the hand takes the wrong place, from the origin of the target; default: its knob or handle, otherwise the edge that moves most'),
    also: z.array(z.object({ target: name, ...motion })).max(8).optional().describe('Parts that move at the same time but differently, e.g. a second gear with the opposite angle × teeth ratio'),
    with: z.array(name).max(59).optional().describe('Parts that are fixed to the target and go along in exactly the same way: for a head that turns, its cover, display, screws and motor. A part that is not listed stays behind')
  }),
  z.object({ type: z.literal('drop'), ...base, height: z.number().min(1).max(2000) })
])

const scene = z.object({
  name: z.string().trim().min(1).max(40).describe('Short, in the language of the user, e.g. "Mit Rucksack"'),
  room: z.enum(ROOMS),
  model: z.object({ at: point, turn: angles.optional() }).describe('Where the origin of the model is in the room'),
  loose: z.array(name).max(60).optional().describe('Names of the parts that can move; all others stand firm'),
  density: z.number().min(0.02).max(20).optional().describe('g/cm³ of the loose parts, default 1.25 (printed plastic)'),
  objects: z.array(object).max(OBJECTS_MAX).optional(),
  actions: z.array(action).max(ACTIONS_MAX).optional(),
  view: z.object({ from: point, to: point }).optional().describe('Camera and the point it looks at; default: everything in view from the front left')
})

const twice = (names: string[]): string | undefined => names.find((n, i) => names.indexOf(n) !== i)

export const scenesIn = z
  .array(scene)
  .max(SCENES_MAX)
  .superRefine((list, c) => {
    const s = twice(list.map((x) => x.name))
    if (s) c.addIssue({ code: 'custom', message: `Two scenes are called "${s}"` })
    for (const x of list) {
      const o = twice((x.objects ?? []).map((y) => y.name))
      if (o) c.addIssue({ code: 'custom', message: `"${x.name}": two objects are called "${o}"` })
      for (const a of x.actions ?? []) if (a.type === 'move' && ![a, ...(a.also ?? [])].every(moves)) c.addIssue({ code: 'custom', message: `"${a.label}": ${MOVES}` })
    }
  })

/** Tuples of zod and of our types are the same; checked here once instead of at every use */
export const asScenes = (v: z.infer<typeof scenesIn>): ModelScene[] =>
  v.map((s) => ({
    ...s,
    ...(s.actions
      ? {
          actions: s.actions.map((a) => {
            if (a.type !== 'move' || !a.with) return a
            const { with: fixed, ...rest } = a
            const { by, axis, at, angle } = a
            const known = new Set([a.target, ...(a.also ?? []).map((x) => x.target)])
            return { ...rest, also: [...(a.also ?? []), ...[...new Set(fixed)].filter((n) => !known.has(n)).map((target) => ({ target, by, axis, at, angle }))] }
          })
        }
      : {})
  }))
