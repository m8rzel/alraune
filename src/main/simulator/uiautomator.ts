// `uiautomator dump` of an Android device → the same element tree as on the iPhone. Pure functions.
import type { SimOrientation } from '@shared/api/simulator'
import type { UiTree } from './driver'
import type { UiNode } from './elements'

export interface Metrics {
  /** Pixels in the natural position of the device */
  width: number
  height: number
  density: number
}

/** `wm size; wm density`: what the user has overridden counts */
export function parseMetrics(text: string): Metrics | null {
  const size = text.match(/Override size: (\d+)x(\d+)/) ?? text.match(/Physical size: (\d+)x(\d+)/)
  const density = text.match(/Override density: (\d+)/) ?? text.match(/Physical density: (\d+)/)
  return size && density && Number(density[1]) > 0 ? { width: Number(size[1]), height: Number(size[2]), density: Number(density[1]) } : null
}

/** Points (dp): what Android developers calculate with */
export const pointsOf = (m: Metrics): { width: number; height: number } => ({ width: Math.round((m.width * 160) / m.density), height: Math.round((m.height * 160) / m.density) })

/** Surface.ROTATION_*: the device is turned counter-clockwise by that many quarters */
export const ORIENTATIONS: SimOrientation[] = ['portrait', 'landscape-right', 'portrait-upside-down', 'landscape-left']

/** Frame on the turned screen → axes of the natural position, in which picture and input stay. */
export function unturned(f: UiNode['frame'], turns: number, m: { width: number; height: number }): UiNode['frame'] {
  switch (turns) {
    case 1:
      return { x: m.width - f.y - f.height, y: f.x, width: f.height, height: f.width }
    case 2:
      return { x: m.width - f.x - f.width, y: m.height - f.y - f.height, width: f.width, height: f.height }
    case 3:
      return { x: f.y, y: m.height - f.x - f.width, width: f.height, height: f.width }
    default:
      return f
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? all
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })

type Attributes = Record<string, string>
const attributesOf = (tag: string): Attributes => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]))

function roleOf(a: Attributes, clickable: boolean): string {
  const c = (a.class ?? '').split('.').pop() ?? ''
  if (/EditText|AutoComplete/.test(c)) return 'TextField'
  if (/Switch|ToggleButton/.test(c)) return 'Switch'
  if (/CheckBox/.test(c)) return 'CheckBox'
  if (/RadioButton/.test(c)) return 'RadioButton'
  if (/SeekBar|RatingBar/.test(c)) return 'Slider'
  if (/Button/.test(c) || clickable) return 'Button'
  if (/TextView/.test(c)) return 'StaticText'
  if (/Image/.test(c)) return 'Image'
  return c === 'View' || c === 'ViewGroup' || !c ? 'Group' : c.replace(/([a-z])([A-Z])/g, '$1 $2')
}

/** Text of what lies inside, as far as it is not operable by itself: the name of a button that has none */
function textInside(n: Raw): string {
  return n.children
    .filter((c) => c.a.clickable !== 'true')
    .map((c) => [c.a['content-desc'] || (c.a.password === 'true' ? '' : c.a.text), textInside(c)].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' ')
}

interface Raw {
  a: Attributes
  children: Raw[]
}

export function parseHierarchy(xml: string): { turns: number; nodes: Raw[] } | null {
  const begin = xml.indexOf('<hierarchy')
  if (begin < 0 || !xml.includes('</hierarchy>')) return null
  const top: Raw = { a: {}, children: [] }
  const stack = [top]
  let turns = 0
  for (const [tag, close, name] of xml.slice(begin).matchAll(/<(\/?)(\w+)(?:\s+[\w-]+="[^"]*")*\s*\/?>/g)) {
    if (name === 'hierarchy') {
      if (!close) turns = Number(attributesOf(tag).rotation) % 4 || 0
    } else if (name !== 'node') continue
    else if (close) {
      if (stack.length > 1) stack.pop()
    } else {
      const n: Raw = { a: attributesOf(tag), children: [] }
      stack[stack.length - 1].children.push(n)
      if (!tag.endsWith('/>')) stack.push(n)
    }
  }
  return { turns, nodes: top.children }
}

/** What the keyboard was told about the field with the cursor. The entries of the history have other columns and are left out. */
export const INPUT_TYPE = "dumpsys input_method | grep -E '^ *inputType=0x[0-9a-f]+ imeOptions=[^ ]+ privateImeOptions='"

/** Is one of them a password (InputType, also a visible one)? null = the device says nothing */
export function secretInput(output: string): boolean | null {
  const types = [...output.matchAll(/^ *inputType=0x([0-9a-f]+) imeOptions=\S+ privateImeOptions=/gm)].map((m) => parseInt(m[1], 16))
  if (!types.length) return null
  return types.some((x) => ((x & 0xf) === 1 && [0x80, 0x90, 0xe0].includes(x & 0xff0)) || ((x & 0xf) === 2 && (x & 0xff0) === 0x10))
}

/**
 * posture: how the device is held when the user has fixed it, otherwise it follows the screen. The text of a password field is never
 * taken over, not even as a label: everything in this tree may go to the provider of the model.
 */
export function treeOf(xml: string, m: Metrics, posture: number | null, secretFocus = false): UiTree | null {
  const h = parseHierarchy(xml)
  if (!h) return null
  // A password made visible with the eye symbol is no password for uiautomator anymore, but still one for the keyboard
  const mark = (n: Raw): void => {
    if (n.a.focused === 'true') n.a.password = 'true'
    n.children.forEach(mark)
  }
  if (secretFocus) h.nodes.forEach(mark)
  const point = (v: number) => Math.round(((v * 160) / m.density) * 10) / 10
  const node = ({ a, children }: Raw): UiNode => {
    const b = (a.bounds ?? '').match(/-?\d+/g)?.map(Number) ?? [0, 0, 0, 0]
    const f = unturned({ x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1] }, h.turns, m)
    const clickable = a.clickable === 'true'
    const role = roleOf(a, clickable)
    const secret = a.password === 'true'
    const field = role === 'TextField'
    const text = secret || (field && a.text === a.hint) ? '' : a.text
    const described = a['content-desc'] || (field ? a.hint : text) || ''
    const checkable = a.checkable === 'true'
    return {
      role,
      subrole: secret ? 'SecureTextField' : null,
      label: described || (clickable && !field ? textInside({ a, children }) : ''),
      value: field ? text : checkable ? (a.checked === 'true' ? 'on' : 'off') : a.selected === 'true' && clickable ? 'selected' : '',
      identifier: (a['resource-id'] ?? '').replace(/^[\w.]+:id\//, ''),
      enabled: a.enabled !== 'false',
      focused: a.focused === 'true',
      frame: { x: point(f.x), y: point(f.y), width: point(f.width), height: point(f.height) },
      children: children.map(node)
    }
  }
  const size = pointsOf(m)
  const app = h.nodes.map((n) => n.a.package).find(Boolean) ?? ''
  return { secretFocus, screen: { ...size, orientation: ORIENTATIONS[posture ?? h.turns] }, root: { role: 'Application', label: app, frame: { x: 0, y: 0, ...size }, children: h.nodes.map(node) } }
}
