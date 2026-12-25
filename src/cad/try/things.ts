// Bodies of the everyday things and rooms for the physics; how they look is in things-view.ts and rooms.ts.
import { Euler, Quaternion } from 'three'
import type { CustomShape, RoomName, SceneObject } from '@shared/model-scene'
import type { Vec3 } from '@shared/model3d'
import type { Primitive } from './shapes'

const S = Math.SQRT1_2
type Turn = [number, number, number, number]
/** z axis to x, z axis to y */
export const TO_X: Turn = [0, S, 0, S]
export const TO_Y: Turn = [-S, 0, 0, S]

/** Degrees around the x, then y, then z axis of the room */
export const turned = (t: Vec3 | undefined): Quaternion => (t ? new Quaternion().setFromEuler(new Euler(...(t.map((d) => (d * Math.PI) / 180) as Vec3), 'ZYX')) : new Quaternion())

/** Half ring standing upright, open at the bottom, as a chain of capsules (band of headphones) */
function arch(r: number, tube: number, z: number, n = 8): Primitive[] {
  return Array.from({ length: n }, (_, i) => {
    const a = ((i + 0.5) / n) * Math.PI
    const q = new Quaternion().setFromEuler(new Euler(0, -a, 0))
    return { type: 'capsule', r: tube, h: (Math.PI * r) / n, at: [r * Math.cos(a), 0, z + r * Math.sin(a)], turn: q.toArray() as Turn }
  })
}

const steelRadius = (kg: number): number => Math.cbrt((kg / 7.85e-6 / Math.PI) * 0.42)

/** Size of the things whose size can be chosen */
export function sizeOf(o: SceneObject): number[] {
  const d: Partial<Record<SceneObject['prop'], number[]>> = { box: [200, 150, 120], board: [600, 200, 18], book: [150, 215, 24], phone: [74, 8, 152], rod: [20, 400], ball: [70] }
  const base = d[o.prop] ?? []
  return base.map((x, i) => o.size?.[i] ?? x)
}

export const DEFAULT_MASS: Record<SceneObject['prop'], number> = { backpack: 4, bag: 3, headphones: 0.28, keys: 0.08, weight: 5, hammer: 0.6, screwdriver: 0.12, mug: 0.35, bottle: 0.8, book: 0.5, phone: 0.2, plant: 1.2, ball: 0.1, box: 1, board: 1.5, rod: 0.2, custom: 0.5 }

function custom(s: CustomShape): Primitive {
  const [a, b = a, c = a] = s.size
  const place = { at: s.at, ...(s.turn ? { turn: turned(s.turn).toArray() as Turn } : {}) }
  switch (s.type) {
    case 'box':
      return { type: 'box', size: [a, b, c], ...place }
    case 'sphere':
      return { type: 'sphere', r: a / 2, ...place }
    case 'cylinder':
      return { type: 'cylinder', r: a / 2, h: b, ...place }
    case 'capsule':
      return { type: 'capsule', r: a / 2, h: Math.max(0.1, b - a), ...place }
    case 'ring':
      return { type: 'torus', r: a / 2, tube: b / 2, ...place }
  }
}

/**
 * Hanging things have their origin where they hang (inside of the loop, at the top), standing things in the middle of their
 * underside, rods in the middle of their axis (along x). Fronts look to −y, towards the viewer.
 */
export function thingShapes(o: SceneObject): Primitive[] {
  const s = sizeOf(o)
  switch (o.prop) {
    case 'backpack':
      return [
        { type: 'torus', r: 26, tube: 4, at: [0, 0, -22], turn: TO_Y },
        { type: 'box', size: [280, 130, 400], round: 50, at: [0, -35, -242] },
        { type: 'box', size: [220, 60, 170], round: 25, at: [0, -105, -330] }
      ]
    case 'bag':
      return [
        { type: 'torus', r: 75, tube: 4, at: [0, 14, -71], turn: TO_Y },
        { type: 'torus', r: 75, tube: 4, at: [0, -14, -71], turn: TO_Y },
        { type: 'box', size: [340, 90, 360], round: 25, at: [0, 0, -290] }
      ]
    case 'headphones':
      return [...arch(78, 6, -72), { type: 'cylinder', r: 38, h: 30, at: [78, 0, -100], turn: TO_X }, { type: 'cylinder', r: 38, h: 30, at: [-78, 0, -100], turn: TO_X }]
    case 'keys':
      return [
        { type: 'torus', r: 14, tube: 1.5, at: [0, 0, -12.5], turn: TO_Y },
        { type: 'box', size: [22, 3, 55], at: [-4, -2, -53] },
        { type: 'box', size: [20, 3, 50], at: [7, 2, -50] }
      ]
    case 'weight': {
      const r = steelRadius(o.mass ?? DEFAULT_MASS.weight)
      return [
        { type: 'torus', r: 18, tube: 4, at: [0, 0, -14], turn: TO_Y },
        { type: 'cylinder', r, h: r * 2.4, at: [0, 0, -34 - r * 1.2] }
      ]
    }
    case 'hammer':
      return [
        { type: 'box', size: [115, 27, 27], round: 4, at: [0, 0, 13.5] },
        { type: 'capsule', r: 13, h: 250, at: [0, 0, -135] }
      ]
    case 'screwdriver':
      return [
        { type: 'capsule', r: 15, h: 75, at: [0, 0, 52] },
        { type: 'cylinder', r: 3.2, h: 125, at: [0, 0, -55] }
      ]
    case 'mug':
      return [
        { type: 'cylinder', r: 41, h: 95, at: [0, 0, 47.5] },
        { type: 'torus', r: 26, tube: 6, at: [52, 0, 50], turn: TO_Y }
      ]
    case 'bottle':
      return [
        { type: 'cylinder', r: 36, h: 180, at: [0, 0, 90] },
        { type: 'cylinder', r: 15, h: 60, at: [0, 0, 210] }
      ]
    case 'plant':
      return [{ type: 'cylinder', r: 58, h: 105, at: [0, 0, 52.5] }]
    case 'ball':
      return [{ type: 'sphere', r: s[0] / 2, at: [0, 0, s[0] / 2] }]
    case 'rod':
      return [{ type: 'cylinder', r: s[0] / 2, h: s[1], turn: TO_X }]
    case 'custom':
      return (o.shapes ?? []).map(custom)
    default:
      return [{ type: 'box', size: s as Vec3, round: o.prop === 'phone' ? Math.min(3, s[1] / 3) : undefined, at: [0, 0, s[2] / 2] }]
  }
}

export interface RoomShape {
  /** Height of the floor; the table top is always at 0 */
  floor: number
  wall: boolean
  /** Depth of the table from the wall and its width to the left and right */
  table: { depth: number; left: number; right: number; thick: number } | null
}

/** x to the right, y away from the viewer, z up. The wall is the plane y = 0, the table top (or the floor without a table) z = 0. */
export const ROOM_SHAPES: Record<RoomName, RoomShape> = {
  workshop: { floor: -900, wall: true, table: { depth: 640, left: 1150, right: 520, thick: 45 } },
  desk: { floor: -740, wall: true, table: { depth: 720, left: 850, right: 850, thick: 28 } },
  kitchen: { floor: -910, wall: true, table: { depth: 620, left: 1400, right: 1400, thick: 40 } },
  hallway: { floor: 0, wall: true, table: null },
  studio: { floor: 0, wall: false, table: null }
}

export function roomBodies(room: RoomName): { name: string; shape: Primitive }[] {
  const r = ROOM_SHAPES[room]
  const out: { name: string; shape: Primitive }[] = [{ name: 'floor', shape: { type: 'box', size: [12000, 12000, 200], at: [0, 0, r.floor - 100] } }]
  if (r.wall) out.push({ name: 'wall', shape: { type: 'box', size: [12000, 200, 8000], at: [0, 100, r.floor + 4000] } })
  if (r.table) out.push({ name: 'table', shape: { type: 'box', size: [r.table.left + r.table.right, r.table.depth, r.table.thick], at: [(r.table.right - r.table.left) / 2, -r.table.depth / 2, -r.table.thick / 2] } })
  return out
}
