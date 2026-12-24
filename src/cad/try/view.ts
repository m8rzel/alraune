// The tab "Try it" of a model page: scene, buttons at the things, pulling with the pointer, bar with pause, restart and sound.
import { Vector3, type BufferGeometry, type Plane, type Vector2 } from 'three'
import type { FilmAnswer, FilmOptions, ModelScene, SceneAction } from '@shared/model-scene'
import type { MeshPart, ModelInfo } from '@shared/model3d'
import type { Grip } from './physics'
import type { Item } from './sim'
import { Sound } from './sound'
import { Stage } from './stage'

export const TRY_CSS = `
.m-try{position:absolute;inset:0;background:var(--bg)}
.m-act{position:absolute;left:0;top:0;display:flex;flex-direction:column;align-items:center;gap:6px;pointer-events:none;will-change:transform}
.m-root .m-act button{pointer-events:auto;background:#fff;color:#1d1d21;height:34px;padding:0 14px;border-radius:17px;box-shadow:0 2px 10px #0004;font-weight:500}
.m-root .m-act button:hover{background:#eef3fc}
.m-act button:disabled{display:none}
.m-hint{position:absolute;left:0;top:0;pointer-events:none;background:#3b82f6;color:#fff;border-radius:12px;padding:2px 9px;font-weight:500}
.m-view{position:absolute;right:12px;top:12px;padding:3px}
.m-root .m-view button{height:28px}
@media(max-width:620px){.m-view{top:62px}}
`

interface Tools {
  t: (s: string) => string
  button: (label: string, onClick: () => void, pressed?: boolean) => HTMLButtonElement
}

const SMOOTH = 2

export function tryView(scenes: ModelScene[], info: ModelInfo, geometries: BufferGeometry[], meshes: MeshPart[], { t, button }: Tools): { node: HTMLElement; show: (on: boolean) => void; resize: () => void; film: (o: FilmOptions) => FilmAnswer | null } {
  const div = (cls: string, text = ''): HTMLDivElement => Object.assign(document.createElement('div'), { className: cls, textContent: text })
  const node = div('m-try')
  node.hidden = true
  const parts = info.parts.map((p, i) => ({ name: p.name, color: p.color, geometry: geometries[i] }))
  const sound = new Sound()
  let stage: Stage | null = null
  let open = false
  let index = 0

  // ---------- Buttons at the things ----------
  const labels = div('')
  const hint = div('m-hint', t('Pull'))
  hint.hidden = true
  let acts: { item: Item; box: HTMLDivElement; buttons: [HTMLButtonElement, SceneAction][] }[] = []
  const makeLabels = (): void => {
    const sim = stage!.sim!
    acts = []
    for (const a of scenes[index].actions ?? []) {
      const item = sim.find(a.target)
      if (!item) continue
      let e = acts.find((x) => x.item === item)
      if (!e) acts.push((e = { item, box: div('m-act'), buttons: [] }))
      const b = document.createElement('button')
      b.type = 'button'
      b.addEventListener('click', () => {
        sound.wake()
        setPaused(false)
        const click = a.type === 'place' && stage!.sim!.away.has(a)
        if (stage!.sim!.run(a) && click) waiting = a
        stage!.touch()
      })
      e.box.append(b)
      e.buttons.push([b, a])
    }
    labels.replaceChildren(...acts.map((a) => a.box))
  }
  /** A part on its way to its place: clicks when it arrives */
  let waiting: SceneAction | null = null
  const p = new Vector3()
  /** Puts a label at a point of the screen: above it, or to the right of it */
  const put = (e: HTMLElement, s: Vector2 | null, beside = false): void => {
    e.style.visibility = s ? '' : 'hidden'
    if (!s) return
    const [w, h] = [node.clientWidth, node.clientHeight]
    const [ew, eh] = [e.offsetWidth, e.offsetHeight]
    const x = ((s.x + 1) / 2) * w + (beside ? 12 : -ew / 2)
    const y = ((1 - s.y) / 2) * h - (beside ? eh / 2 : eh + 14)
    // Below the tabs, above the bar
    e.style.transform = `translate(${Math.max(8, Math.min(w - ew - 8, x))}px,${Math.max(100, Math.min(h - eh - 74, y))}px)`
  }
  const frame = (): void => {
    const sim = stage!.sim!
    if (waiting && !sim.away.has(waiting)) {
      waiting = null
      sound.click()
    }
    for (const { item, box, buttons } of acts) {
      for (const [b, a] of buttons) {
        const text = sim.canRun(a) ? sim.labelOf(a) : null
        b.disabled = !text
        if (text && b.textContent !== text) b.textContent = text
      }
      put(box, stage!.edge(item), true)
    }
    if (held) put(hint, stage!.project(held.grip.body.toWorld(held.grip.local, p)))
  }

  // ---------- Pulling ----------
  let held: { grip: Grip; plane: Plane } | null = null
  const place = (e: PointerEvent): [number, number] => {
    const r = node.getBoundingClientRect()
    return [((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2]
  }
  const hover = (e: PointerEvent): void => {
    if (held || !stage || e.pointerType === 'touch') return
    const hit = e.buttons ? null : stage.pick(...place(e))
    const item = hit?.item.body.movable ? hit.item : null
    stage.mark(item)
    node.style.cursor = item ? 'grab' : ''
    hint.hidden = !item
    if (item) put(hint, stage.project(hit!.point))
  }
  const listen = (c: HTMLCanvasElement, s: Stage): void => {
    // Capture: before the camera controls see the event
    c.addEventListener('pointerdown', (e) => {
      sound.wake()
      if (!e.isPrimary || e.button || held) return
      const hit = s.pick(...place(e))
      held = hit && s.grab(hit)
      if (!held) return
      e.stopImmediatePropagation()
      setPaused(false)
      c.setPointerCapture(e.pointerId)
      s.mark(hit!.item)
      hint.hidden = false
      node.style.cursor = 'grabbing'
    }, { capture: true })
    c.addEventListener('pointermove', (e) => (held && e.isPrimary ? s.drag(held, ...place(e)) : hover(e)))
    const drop = (e: PointerEvent): void => {
      if (!held || !e.isPrimary) return
      s.sim!.release(held.grip)
      held = null
      s.mark(null)
      hint.hidden = true
      node.style.cursor = ''
    }
    for (const n of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) c.addEventListener(n, drop)
    c.addEventListener('pointerleave', () => {
      if (held) return
      s.mark(null)
      hint.hidden = true
    })
  }

  // ---------- Bar ----------
  const bar = div('m-bar m-card')
  const choose = scenes.length > 1 ? scenes.map((s, i) => {
    const b = button(s.name, () => load(i), i === 0)
    b.textContent = s.name
    return b
  }) : []
  const pauseButton = button('Pause', () => setPaused(!stage?.paused))
  const setPaused = (on: boolean): void => {
    if (!stage) return
    stage.paused = on
    pauseButton.textContent = t(on ? 'Continue' : 'Pause')
  }
  const restart = (): void => {
    if (!stage) return
    held = waiting = null
    hint.hidden = true
    stage.reset(true)
    setPaused(false)
    makeLabels()
  }
  const soundButton = button('Sound', () => {
    sound.on = !sound.on
    sound.wake()
    soundButton.setAttribute('aria-pressed', String(sound.on))
  }, true)
  bar.append(...choose, pauseButton, button('Restart', restart), soundButton)
  const view = div('m-view m-card')
  view.append(button('Reset view', () => stage?.home()))
  const wait = div('m-note', t('Preparing the scene …'))
  node.append(wait, labels, hint, view, bar)

  const make = (): Stage => {
    if (stage) return stage
    const s = (stage = new Stage(parts, meshes))
    s.gl.domElement.setAttribute('aria-label', t('Try it'))
    node.prepend(s.gl.domElement)
    s.onFrame = frame
    s.onKnock = (speed, mass) => sound.knock(speed, mass)
    listen(s.gl.domElement, s)
    return s
  }
  const load = (i: number): void => {
    index = i
    choose.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)))
    const s = make()
    held = waiting = null
    hint.hidden = true
    s.load(scenes[i], true)
    setPaused(false)
    makeLabels()
    resize()
    wait.hidden = true
  }
  const resize = (): void => {
    if (open && stage && node.clientWidth && node.clientHeight) stage.size(node.clientWidth, node.clientHeight, Math.min(window.devicePixelRatio || 1, SMOOTH))
  }
  return {
    node,
    resize,
    show(on) {
      open = on
      node.hidden = !on
      if (!on) return stage?.stop()
      if (stage) {
        resize()
        return stage.start()
      }
      // First show the note, then compute the shapes
      requestAnimationFrame(() => setTimeout(() => {
        if (!stage) load(index)
        if (open) stage!.start()
      }))
    },
    film({ scene, action, seconds }) {
      const spec = scenes[scene]
      if (!spec) return null
      const s = new Stage(parts, meshes)
      try {
        const act = action === undefined ? null : (spec.actions?.[action] ?? null)
        return { ...s.film(spec, act, seconds ?? (act?.type === 'place' || act?.type === 'move' ? 5 : 3)), all: s.check(scenes) }
      } finally {
        s.gl.dispose()
        s.gl.forceContextLoss()
      }
    }
  }
}
