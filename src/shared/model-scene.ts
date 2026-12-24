// Scenes of a 3D model ("Try it"): the part in a room, with everyday things and actions. Written by the agent as plain data,
// kept in the page next to the source. Lengths in mm, angles in degrees, masses in kg.
import type { Vec3 } from './model3d'

export const ROOMS = ['workshop', 'desk', 'kitchen', 'hallway', 'studio'] as const
export type RoomName = (typeof ROOMS)[number]
export const PROPS = ['backpack', 'bag', 'headphones', 'keys', 'weight', 'hammer', 'screwdriver', 'mug', 'bottle', 'book', 'phone', 'plant', 'ball', 'box', 'board', 'rod', 'custom'] as const
export type PropName = (typeof PROPS)[number]

export const SCENES_MAX = 6
export const OBJECTS_MAX = 12
export const ACTIONS_MAX = 6

export interface CustomShape {
  type: 'box' | 'sphere' | 'cylinder' | 'capsule' | 'ring'
  /** box: width, depth, height; sphere: diameter; cylinder/capsule: diameter, length; ring: middle diameter, thickness */
  size: number[]
  at?: Vec3
  turn?: Vec3
  color?: string
}

export interface SceneObject {
  name: string
  prop: PropName
  at: Vec3
  turn?: Vec3
  /** box, board, book, phone: width, depth, height; rod: diameter, length; ball: diameter */
  size?: number[]
  mass?: number
  color?: string
  /** Does not move */
  fixed?: boolean
  shapes?: CustomShape[]
}

/** Way of a part: along `by` and/or around an axis (direction and a point on it, in the room) by `angle` degrees */
export interface Motion {
  by?: Vec3
  axis?: Vec3
  at?: Vec3
  angle?: number
}

export type SceneAction = { label: string; target: string } & (
  | { type: 'push'; direction: Vec3; strength?: 'light' | 'medium' | 'strong' }
  /** The hand moves the target from `from` (offset to its place in the scene) to its place (`label`) and away again (`back`) */
  | { type: 'place'; from: Vec3; turn?: Vec3; via?: Vec3[]; back?: string; start?: 'away' | 'placed'; hand_from?: Vec3; hand_at?: Vec3 }
  /** A lid, a drawer, a crank: the hand moves it and lets go (`label`), and back again (`back`); `also` moves along with it (gears) */
  | ({ type: 'move'; back?: string; hand_from?: Vec3; hand_at?: Vec3; also?: ({ target: string } & Motion)[] } & Motion)
  | { type: 'drop'; height: number }
)

export interface ModelScene {
  name: string
  room: RoomName
  /** Where the origin of the model lies in the room */
  model: { at: Vec3; turn?: Vec3 }
  /** Parts of the model that can move; all others stand firm */
  loose?: string[]
  /** g/cm³ for loose parts, default 1.25 (printed plastic) */
  density?: number
  objects?: SceneObject[]
  actions?: SceneAction[]
  view?: { from: Vec3; to: Vec3 }
}

/** What the test run found out, for the agent */
export interface SceneReport {
  text: string[]
  problems: string[]
}

export interface FilmOptions {
  scene: number
  /** Index of the action to film; missing = only coming to rest */
  action?: number
  seconds?: number
}

export interface FilmResult {
  /** PNG as a data URL */
  picture: string
  report: SceneReport
}
/** Answer of the page: the film and the problems of all scenes */
export interface FilmAnswer extends FilmResult {
  all: string[]
}
