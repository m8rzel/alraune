// "As with a real mouse" check without a real mouse: computes in the window what simulated mouse events don't reveal.
//
// 1. Drag regions: macOS never passes clicks in a drag region (app-region: drag) on to the page – Playwright clicks
//    do, because they bypass the window system. Chromium collects the regions per element in DOM order, a
//    later one wins (drag adds, no-drag subtracts), z-index doesn't count. The check replicates this and reports
//    every clickable element whose center or an inner point near its end lies in a drag region.
// 2. Covered: elementFromPoint at the center of every visible clickable element must hit the element itself (or a
//    child). With an open dialog only the topmost dialog counts. Anything hidden by an intended layer (sliding
//    sidebar [data-ui-layer], menu, list, popover) counts as not visible and is skipped.
//
// Usage (Playwright): const { auditUi } = require('./lib/ui-audit.cjs'); const r = await auditUi(page, 'state')
// Returns { state, problems: [{ kind: 'drag'|'covered', label, at, by? }], checked }.

function auditInPage() {
  const CLICKABLE =
    'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=option], [role=switch], [role=checkbox], [role=radio], [contenteditable=true]'
  const vw = window.innerWidth
  const vh = window.innerHeight
  const regionOf = (el) => {
    const cs = getComputedStyle(el)
    const v = cs.getPropertyValue('app-region') || cs.getPropertyValue('-webkit-app-region')
    return v === 'drag' || v === 'no-drag' ? v : null
  }
  // Drag regions in DOM order
  const regions = []
  for (const el of document.querySelectorAll('body *')) {
    const r = regionOf(el)
    if (!r) continue
    const b = el.getBoundingClientRect()
    if (b.width <= 0 || b.height <= 0) continue
    if (getComputedStyle(el).display === 'none') continue
    regions.push({ r, x1: b.left, y1: b.top, x2: b.right, y2: b.bottom })
  }
  const dragAt = (x, y) => {
    let last = null
    for (const g of regions) if (x >= g.x1 && x < g.x2 && y >= g.y1 && y < g.y2) last = g.r
    return last === 'drag'
  }
  // Visible area: window and all ancestors with overflow clipping
  const visibleRect = (el) => {
    const b = el.getBoundingClientRect()
    let x1 = Math.max(0, b.left), y1 = Math.max(0, b.top), x2 = Math.min(vw, b.right), y2 = Math.min(vh, b.bottom)
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (/(hidden|auto|scroll|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
        const pb = p.getBoundingClientRect()
        x1 = Math.max(x1, pb.left); y1 = Math.max(y1, pb.top); x2 = Math.min(x2, pb.right); y2 = Math.min(y2, pb.bottom)
      }
    }
    return x2 - x1 >= 4 && y2 - y1 >= 4 ? { x1, y1, x2, y2 } : null
  }
  // pointer-events and visibility are inherited: the computed value on the element is enough. display and opacity are not.
  const shown = (el) => {
    if (el.closest('[aria-hidden="true"], [inert], .xterm, [data-ui-audit-skip]')) return false
    const own = getComputedStyle(el)
    if (own.visibility === 'hidden' || own.pointerEvents === 'none') return false
    for (let p = el; p; p = p.parentElement) if (getComputedStyle(p).display === 'none') return false
    return true
  }
  // Transparent (hover buttons): still an error under a drag region, but overlap only matters on hover
  const transparent = (el) => {
    for (let p = el; p; p = p.parentElement) if (Number(getComputedStyle(p).opacity) === 0) return true
    return false
  }
  const label = (el) =>
    (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-testid') || el.textContent || el.getAttribute('placeholder') || el.tagName.toLowerCase())
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
  const dialogs = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal=true]')].filter(shown)
  const scope = dialogs.length ? dialogs[dialogs.length - 1] : document.body
  const LAYER = '[data-ui-layer], [role=menu], [role=listbox], [data-popover-layer]'
  const problems = []
  let checked = 0
  for (const el of scope.querySelectorAll(CLICKABLE)) {
    if (!shown(el)) continue
    const v = visibleRect(el)
    if (!v) continue
    const cx = (v.x1 + v.x2) / 2, cy = (v.y1 + v.y2) / 2
    const hit = document.elementFromPoint(cx, cy)
    const layer = hit && hit.closest(LAYER)
    if (layer && !layer.contains(el)) continue // lies under an intended layer
    checked++
    const pts = [[cx, cy], [v.x1 + (v.x2 - v.x1) * 0.2, cy], [v.x1 + (v.x2 - v.x1) * 0.8, cy], [cx, v.y1 + (v.y2 - v.y1) * 0.2], [cx, v.y1 + (v.y2 - v.y1) * 0.8]]
    const at = `${Math.round(cx)},${Math.round(cy)}`
    if (pts.some(([x, y]) => dragAt(x, y))) problems.push({ kind: 'drag', label: label(el), at })
    if (hit && hit !== el && !el.contains(hit) && !transparent(el)) {
      // An ancestor without its own target (e.g. a label around an input) does not count as covering
      if (hit.contains(el) && hit.tagName === 'LABEL') continue
      problems.push({ kind: 'covered', label: label(el), at, by: label(hit) + ` <${hit.tagName.toLowerCase()}>` })
    }
  }
  return { problems, checked }
}

async function auditUi(page, state) {
  const r = await page.evaluate(auditInPage)
  return { state, ...r }
}

module.exports = { auditUi, auditInPage }
