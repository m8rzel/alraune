// The tab with the building instructions: first what is needed, then step by step. New parts slide to their place, those of earlier
// steps are already there. The same drawing gives the pictures for the agent and for the PDF.
import { Vector3 } from 'three'
import type { ModelInfo, Vec3 } from '@shared/model3d'
import { added, fillSizes, hasFixedSizes, otherSizes, partList, type ModelStep, type StepView } from '@shared/model-steps'

export const STEPS_CSS = `
.m-steps{overflow:clip;position:absolute;right:12px;top:56px;width:308px;max-width:calc(100% - 24px);max-height:calc(100% - 72px);display:flex;flex-direction:column;box-sizing:border-box}
.m-steps .words{overflow:auto;padding:14px 16px 6px;-webkit-user-select:text;user-select:text}
.m-steps small{color:var(--mute)}
.m-steps h2{margin:1px 0 6px;font-size:18px;font-weight:600;line-height:1.25}
.m-steps h3{margin:14px 0 4px;font-size:13px;font-weight:600}
.m-steps p{margin:0 0 10px;font-size:14px;line-height:1.45;white-space:pre-line}
.m-steps p.care{background:#e79a4526;border-left:3px solid #dc9a2c;border-radius:4px;padding:7px 10px;font-size:13px}
.m-steps ul{margin:0 0 10px;padding:0;list-style:none}
.m-steps li{display:flex;gap:8px;align-items:baseline;padding:4px 0;border-top:1px solid var(--line)}
.m-steps li:first-child{border-top:0}
.m-steps li b{font-weight:600;min-width:30px;font-variant-numeric:tabular-nums;white-space:nowrap}
.m-steps li span{flex:1;min-width:0}
.m-steps li small{display:block;font-variant-numeric:tabular-nums}
.m-steps li i{width:11px;height:11px;border-radius:3px;border:1px solid var(--line);flex:none;align-self:center}
.m-steps .go{display:flex;gap:6px;align-items:center;padding:8px 10px;border-top:1px solid var(--line)}
.m-steps .go span{flex:1}
.m-root .m-steps button.next{background:var(--on);color:var(--onink)}
.m-root .m-steps button:disabled{opacity:.35;cursor:default}
@media(max-width:300px){.m-steps .go{padding:6px;gap:2px}.m-root .m-steps button{padding:0 8px}}
.m-steps .bar{height:3px;background:var(--line)}
.m-steps .bar i{display:block;height:100%;background:var(--on);transition:width .25s}
@media(max-width:620px){.m-steps{left:10px;right:10px;top:auto;bottom:calc(10px + env(safe-area-inset-bottom));width:auto;max-width:none;max-height:46%}}
`

export interface Stage {
  /** Parts to be seen, by index; all others are hidden */
  seen: Set<number>
  /** The ones added now, each moved by its way */
  fresh: Map<number, Vector3>
}

export interface StepsHost {
  root: HTMLElement
  t: (s: string) => string
  num: (n: number, d?: number) => string
  /** null = the model as usual */
  stage: (s: Stage | null) => void
  /** Camera on the parts of the stage and on the way of the new ones */
  aim: (dir: Vec3, stage: Stage, side: number, below: number) => void
  /** Draws one picture into the canvas */
  shoot: (dir: Vec3, stage: Stage, w: number, h: number) => HTMLCanvasElement
}

const DIRS: Record<StepView, Vec3> = { iso: [1, -1.25, 0.9], front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1], below: [1, -1.25, -0.9] }

export interface StepsTab {
  node: HTMLElement
  show: (on: boolean) => void
  resize: () => void
  /** One picture per step (JPEG data URLs), or all in one for the agent */
  pictures: (sheet: boolean) => string[]
}

export function stepsTab(info: ModelInfo, h: StepsHost): StepsTab {
  const all = info.steps!
  const { t, num } = h
  const fill = (s: string): string => fillSizes(s, info.sizes, num)
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), { className: cls, textContent: text })
  const index = new Map(info.parts.map((p, i) => [p.name, i]))
  const named = new Set(all.steps.flatMap((s) => added(s).flatMap((x) => x.parts)))
  /** Parts that no step adds are there from the beginning, e.g. a wall or a model of one part */
  const always = info.parts.flatMap((p, i) => (named.has(p.name) ? [] : [i]))
  const stageOf = (k: number, way = 1): Stage => {
    const s: ModelStep | undefined = all.steps[k]
    if (!s) return { seen: new Set(info.parts.keys()), fresh: new Map() }
    const of = (names: string[]): number[] => names.flatMap((n) => index.get(n) ?? [])
    if (s.shows?.length) return { seen: new Set(of(s.shows)), fresh: new Map() }
    if (!always.length && !all.steps.slice(0, k + 1).some((x) => added(x).length)) return { seen: new Set(info.parts.keys()), fresh: new Map() }
    return { seen: new Set([...always, ...all.steps.slice(0, k + 1).flatMap((x) => added(x).flatMap((y) => of(y.parts)))]), fresh: new Map(added(s).flatMap((y) => of(y.parts).map((i): [number, Vector3] => [i, new Vector3(...(y.from ?? [0, 0, 0])).multiplyScalar(way)]))) }
  }

  const node = el('div', 'm-steps m-card')
  node.hidden = true
  const bar = el('div', 'bar')
  const done = el('i')
  bar.append(done)
  const words = el('div', 'words')
  words.setAttribute('aria-live', 'polite')
  const go = el('div', 'go')
  const button = (text: string, f: () => void, cls = ''): HTMLButtonElement => {
    const b = el('button', cls, t(text))
    b.type = 'button'
    b.addEventListener('click', f)
    return b
  }
  const back = button('Previous step', () => open(at - 1))
  const again = button('↻', () => play())
  again.title = t('Show again')
  again.setAttribute('aria-label', t('Show again'))
  const next = button('Next step', () => open(at < all.steps.length - 1 ? at + 1 : -1), 'next')
  go.append(back, el('span'), again, next)
  node.append(bar, words, go)

  /** -1 = what is needed */
  let at = -1
  let on = false
  let run = 0

  const list = (title: string, items: HTMLElement[]): HTMLElement[] => {
    if (!items.length) return []
    const ul = el('ul')
    ul.append(...items)
    return [el('h3', '', t(title)), ul]
  }
  const item = (count: string, name: string, note = '', color = ''): HTMLElement => {
    const li = el('li')
    if (color) li.append(Object.assign(el('i'), { style: `background:${color}` }))
    if (count) li.append(el('b', '', count))
    const s = el('span', '', name)
    if (note) s.append(el('small', '', note))
    li.append(s)
    return li
  }
  /** Texts with plain numbers after the user has changed the sizes */
  const other = otherSizes(all, info.sizes)
  const stale = (is: boolean): HTMLElement[] =>
    other && is ? [el('p', 'care', t('Written for {sizes}. Sizes in the text can be wrong now, the list of parts is right.').replace('{sizes}', other.map((x) => `${x.label} ${num(x.value)} ${x.unit}`.trim()).join(', ')))] : []
  const write = (): void => {
    const s = all.steps[at]
    if (!s)
      words.replaceChildren(
        el('small', '', [t('{n} steps').replace('{n}', String(all.steps.length)), all.minutes ? t('about {n} min of work').replace('{n}', num(all.minutes)) : ''].filter(Boolean).join(' · ')),
        el('h2', '', t('What you need')),
        ...stale((all.materials ?? []).some(hasFixedSizes)),
        ...list('Parts', partList(info).map((p) => item(`${p.count}×`, p.name, `${p.size.map((x) => num(x, 1)).join(' × ')} mm`, p.color))),
        ...list('Material', (all.materials ?? []).map((m) => item(m.amount ? fill(m.amount) : '', fill(m.name), m.note ? fill(m.note) : ''))),
        ...list('Tools', (all.tools ?? []).map((x) => item('', fill(x))))
      )
    else
      words.replaceChildren(
        el('small', '', t('Step {a} of {b}').replace('{a}', String(at + 1)).replace('{b}', String(all.steps.length))),
        el('h2', '', fill(s.title)),
        ...stale(hasFixedSizes(s)),
        el('p', '', fill(s.text)),
        ...(s.uses?.length ? [Object.assign(el('ul'), { className: 'uses' })] : []),
        ...(s.warning ? [el('p', 'care', fill(s.warning))] : [])
      )
    words.querySelector('.uses')?.append(...(s?.uses ?? []).map((x) => item('', fill(x))))
    words.scrollTop = 0
    done.style.width = `${((at + 1) / all.steps.length) * 100}%`
    back.disabled = at < 0
    again.hidden = !s || !added(s).some((x) => x.from)
    next.textContent = t(at < 0 ? 'Start' : at < all.steps.length - 1 ? 'Next step' : 'From the start')
  }
  const place = (): void => {
    const narrow = h.root.clientWidth <= 620
    h.aim(DIRS[all.steps[at]?.view ?? 'iso'], stageOf(at), narrow ? 0 : node.offsetWidth + 12, narrow ? node.offsetHeight + 10 : 0)
  }
  /** The new parts wait a moment at their distance, then slide in */
  const play = (): void => {
    const id = ++run
    if (again.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return h.stage(stageOf(at, 0))
    const start = performance.now()
    const step = (now: number): void => {
      if (id !== run || !on) return
      const k = Math.max(0, Math.min(1, (now - start - 500) / 1100))
      h.stage(stageOf(at, 1 - k * k * (3 - 2 * k)))
      if (k < 1) requestAnimationFrame(step)
    }
    step(start)
  }
  const open = (k: number): void => {
    at = Math.max(-1, Math.min(all.steps.length - 1, k))
    write()
    place()
    play()
  }
  window.addEventListener('keydown', (e) => {
    if (!on || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
    if (e.key === 'ArrowRight' && at < all.steps.length - 1) open(at + 1)
    if (e.key === 'ArrowLeft' && at >= 0) open(at - 1)
  })

  return {
    node,
    show: (v) => {
      if (v === on) return
      on = v
      node.hidden = !v
      run++
      if (v) open(at)
      else h.stage(null)
    },
    resize: () => {
      if (on) place()
    },
    pictures: (sheet) => {
      const shots = all.steps.map((s, i) => h.shoot(DIRS[s.view ?? 'iso'], stageOf(i), sheet ? 480 : 1000, sheet ? 360 : 750))
      if (!sheet) return shots.map((c) => c.toDataURL('image/jpeg', 0.88))
      const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(shots.length))))
      const out = el('canvas')
      out.width = cols * 480
      out.height = Math.ceil(shots.length / cols) * 360
      const g = out.getContext('2d')!
      g.fillStyle = '#fff'
      g.fillRect(0, 0, out.width, out.height)
      shots.forEach((c, i) => {
        const [x, y] = [(i % cols) * 480, Math.floor(i / cols) * 360]
        g.drawImage(c, x, y)
        g.strokeStyle = '#c9c9c6'
        g.strokeRect(x + 0.5, y + 0.5, 479, 359)
        g.fillStyle = '#26262a'
        g.font = '600 16px system-ui, sans-serif'
        g.fillText(`${i + 1}  ${all.steps[i].title}`, x + 10, y + 24, 460)
      })
      return [out.toDataURL('image/png')]
    }
  }
}
