// Sliders for the sizes of a model. The page cannot build anything itself: it asks the app around it and gets the new shape back.
// Without an app that answers (share link, saved file, thumbnail) the panel never appears.
import { limitSize, MODEL_SIZES_MESSAGE, type ModelInfo, type ModelSizePreview, type SizesToApp, type SizesToPage } from '@shared/model3d'

export const SIZES_CSS = `
.m-sizes{padding:10px 12px;width:250px}
.m-sizes label{display:grid;grid-template-columns:1fr auto auto;align-items:baseline;gap:0 5px;margin-bottom:8px}
.m-sizes label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.m-sizes label i{font-style:normal;color:var(--mute);min-width:20px}
.m-sizes input[type=number]{font:inherit;color:inherit;width:58px;box-sizing:border-box;height:24px;padding:0 4px;text-align:right;background:none;border:1px solid var(--line);border-radius:6px;font-variant-numeric:tabular-nums;appearance:textfield;-moz-appearance:textfield}
.m-sizes input::-webkit-inner-spin-button{display:none}
.m-sizes input[type=range]{grid-column:1/-1;width:100%;margin:5px 0 0;accent-color:var(--on)}
.m-sizes p{margin:0 0 8px;color:var(--mute);font-size:12px}
.m-sizes p.bad{color:#c2412d}
.m-side.m-sizes{padding-bottom:0}
.m-sizes div{display:flex;gap:6px;justify-content:flex-end;position:sticky;bottom:0;padding:4px 0 10px;background:linear-gradient(transparent,var(--solid) 5px)}
.m-sizes button:disabled{opacity:.4;cursor:default;background:none}
.m-sizes button.go:not(:disabled){background:var(--on);color:var(--onink)}
@media(max-width:620px){.m-sizes input[type=number]{font-size:16px;height:30px}.m-side.m-sizes{left:10px;right:10px;width:auto;max-width:none;max-height:40%}.m-root:has(.m-sizes:not([hidden])) .m-size{display:none}.m-sizes label{margin-bottom:4px}}
`

export async function unzip(data: string): Promise<Uint8Array> {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
}

interface Tools {
  t: (s: string) => string
  button: (label: string, onClick: () => void) => HTMLButtonElement
}

/** onShape: puts the new shape into the view; onHost: an app is there, the sliders work */
export function sizesPanel(info: ModelInfo, { t, button }: Tools, onShape: (p: ModelSizePreview) => Promise<void>, onHost: () => void): { node: HTMLElement } {
  const node = document.createElement('div')
  node.className = 'm-side m-sizes m-card'
  const sizes = info.sizes ?? []
  if (!sizes.length || window.parent === window) return { node }
  const saved = Object.fromEntries(sizes.map((s) => [s.label, s.value]))
  let now = { ...saved }
  /** The values the visible shape has */
  let shown = { ...saved }
  const same = (a: Record<string, number>, b: Record<string, number>): boolean => sizes.every((s) => a[s.label] === b[s.label])

  let nr = 0
  let waiting: ((a: Extract<SizesToPage, { op: 'answer' }>) => void) | null = null
  const send = (m: SizesToApp): void => window.parent.postMessage(m, '*')
  const ask = (op: 'preview' | 'save', values: Record<string, number>): Promise<Extract<SizesToPage, { op: 'answer' }>> =>
    new Promise((resolve) => {
      waiting = resolve
      send({ type: MODEL_SIZES_MESSAGE, op, nr: ++nr, sizes: values })
    })
  let hosted = false
  window.addEventListener('message', (e) => {
    const m = e.data as SizesToPage | null
    if (e.source !== window.parent || m?.type !== MODEL_SIZES_MESSAGE) return
    if (m.op === 'host' && !hosted) {
      hosted = true
      onHost()
    }
    if (m.op === 'answer' && m.nr === nr) {
      const done = waiting
      waiting = null
      done?.(m)
    }
  })

  let state: '' | 'building' | 'saving' = ''
  let error = ''
  /** One build at a time, always with the newest values: while dragging, the shape follows as fast as it can be built */
  const preview = async (): Promise<void> => {
    refresh()
    if (state) return
    while (!same(now, shown)) {
      state = 'building'
      refresh()
      const values = { ...now }
      const a = await ask('preview', values)
      let ok = false
      if (a.preview)
        ok = await onShape(a.preview).then(
          () => true,
          () => false
        )
      error = ok ? '' : t('With these sizes the part cannot be built.')
      if (ok) shown = values
      else if (same(now, values)) break
    }
    state = ''
    refresh()
  }
  const save = async (): Promise<void> => {
    if (state) return
    state = 'saving'
    refresh()
    // The app opens the new version, which replaces this page
    const a = await ask('save', { ...now })
    state = ''
    error = a.error ?? ''
    refresh()
  }

  const fields = sizes.map((s) => {
    const row = document.createElement('label')
    const [name, unit] = [document.createElement('span'), document.createElement('i')]
    name.textContent = name.title = s.label
    unit.textContent = s.unit
    const [box, slider] = ['number', 'range'].map((type) => {
      const i = document.createElement('input')
      Object.assign(i, { type, min: String(s.min), max: String(s.max), step: String(s.step), value: String(s.value) })
      i.setAttribute('aria-label', s.unit ? `${s.label} (${s.unit})` : s.label)
      return i
    })
    const take = (i: HTMLInputElement): void => {
      const v = Number(i.value)
      if (i.value !== '' && Number.isFinite(v)) now = { ...now, [s.label]: limitSize(s, v) }
      void preview()
    }
    slider.addEventListener('input', () => take(slider))
    box.addEventListener('change', () => take(box))
    row.append(name, box, unit, slider)
    return { s, box, slider, row }
  })
  const note = document.createElement('p')
  note.setAttribute('role', 'status')
  const reset = button('Reset', () => {
    now = { ...saved }
    error = ''
    void preview()
  })
  const apply = button('Apply', () => void save())
  apply.className = 'go'
  const row = document.createElement('div')
  row.append(reset, apply)
  node.append(...fields.map((f) => f.row), note, row)

  function refresh(): void {
    for (const f of fields) {
      f.box.value = f.slider.value = String(now[f.s.label])
      f.box.disabled = f.slider.disabled = state === 'saving'
    }
    const changed = !same(now, saved)
    reset.disabled = !changed || state === 'saving'
    apply.disabled = !changed || !!state || !same(now, shown)
    note.className = error && !state ? 'bad' : ''
    note.textContent =
      state === 'saving' ? t('Saving …')
      : state ? t('Building …')
      : error || t(changed && (info.scenes?.length || info.loads?.length) ? '"Try it" and the load tests still show the saved sizes until you apply the new ones.' : 'Applying saves a new version.')
  }
  refresh()
  send({ type: MODEL_SIZES_MESSAGE, op: 'hello' })
  return { node }
}
