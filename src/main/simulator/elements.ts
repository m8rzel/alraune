// Accessibility tree of the device → short list with refs for the agent. Pure functions, no driver.
export interface UiNode {
  role: string
  subrole?: string | null
  label?: string | null
  value?: string | null
  title?: string | null
  identifier?: string | null
  enabled?: boolean
  focused?: boolean
  hidden?: boolean
  frame: { x: number; y: number; width: number; height: number }
  children: UiNode[]
}

export interface UiElement {
  ref: string
  role: string
  label: string
  value: string
  identifier: string
  enabled: boolean
  focused: boolean
  secure: boolean
  frame: UiNode['frame']
}

const ACTIONABLE = /button|textfield|textarea|securetext|switch|checkbox|radio|slider|link|tab|cell|popup|menuitem|combobox|searchfield/i
export const MAX_ELEMENTS = 160

export const isSecure = (n: Pick<UiNode, 'role' | 'subrole'>): boolean => /secure/i.test(`${n.role} ${n.subrole ?? ''}`)
const clean = (s: unknown) => (s === null || s === undefined ? '' : String(s)).replace(/[\uFFFC\s]+/g, ' ').trim()
export const roleName = (role: string) => role.replace(/^AX/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()

/** Visible elements with text or a function, in reading order of the tree. */
export function listElements(root: UiNode, screen: { width: number; height: number }): UiElement[] {
  const out: UiElement[] = []
  const walk = (n: UiNode, top: boolean) => {
    if (n.hidden) return
    const f = n.frame
    const label = clean(n.label) || clean(n.title)
    const value = isSecure(n) ? '' : clean(n.value)
    const visible = !!f && f.width > 0 && f.height > 0 && f.x < screen.width && f.y < screen.height && f.x + f.width > 0 && f.y + f.height > 0
    if (!top && visible && (label || value || ACTIONABLE.test(n.role)))
      out.push({ ref: `e${out.length + 1}`, role: roleName(n.role), label, value, identifier: clean(n.identifier), enabled: n.enabled !== false, focused: !!n.focused, secure: isSecure(n), frame: f })
    for (const c of n.children ?? []) walk(c, false)
  }
  walk(root, true)
  return out
}

/** Smallest described element under a point (for "select element"). */
export function elementAtPoint(list: UiElement[], x: number, y: number): UiElement | null {
  const area = (e: UiElement) => e.frame.width * e.frame.height
  const hits = list.filter(({ frame: f }) => x >= f.x && y >= f.y && x <= f.x + f.width && y <= f.y + f.height)
  return hits.sort((a, b) => area(a) - area(b))[0] ?? null
}

/** Centre of the visible part: a half scrolled-out row must still be hit. */
export function tapPoint(f: UiNode['frame'], screen: { width: number; height: number }): { x: number; y: number } {
  const x1 = Math.max(0, f.x)
  const y1 = Math.max(0, f.y)
  const x2 = Math.min(screen.width, f.x + f.width)
  const y2 = Math.min(screen.height, f.y + f.height)
  return { x: Math.round(((x1 + x2) / 2) * 10) / 10, y: Math.round(((y1 + y2) / 2) * 10) / 10 }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export function formatElements(app: string, screen: { width: number; height: number; orientation: string }, list: UiElement[]): string {
  const lines = list.slice(0, MAX_ELEMENTS).map((e) => {
    const flags = [!e.enabled && 'disabled', e.focused && 'focused', e.secure && 'password field'].filter(Boolean)
    const f = e.frame
    return `${e.ref} ${e.role}${e.label ? ` "${clip(e.label, 120)}"` : ''}${e.value ? ` = "${clip(e.value, 120)}"` : ''}${e.identifier && e.identifier !== e.label ? ` #${clip(e.identifier, 60)}` : ''}${flags.length ? ` (${flags.join(', ')})` : ''} [${Math.round(f.x)},${Math.round(f.y)} ${Math.round(f.width)}×${Math.round(f.height)}]`
  })
  if (list.length > MAX_ELEMENTS) lines.push(`… ${list.length - MAX_ELEMENTS} more elements; scroll or use sim_screenshot`)
  return `App: ${app || '(home screen)'}\nScreen: ${screen.width}×${screen.height} points, ${screen.orientation}\n${lines.length ? lines.join('\n') : '(no elements found; the app may draw its own content – use sim_screenshot)'}`
}
