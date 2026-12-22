/**
 * Placeholder at the start of the headers: keeps the title bar's space free (toggle, back/forward, project) as far as it
 * reaches into the content. --tb-nav-end is set by TitleBar, --tb-place-w by PlaceBar, --main-left by the shell (width of the open sidebar or 0).
 */
export function HeaderLead() {
  return <span aria-hidden data-header-lead className="flex-none" style={{ width: HEADER_LEAD_WIDTH }} />
}

// Right edge of the title row: arrows (--tb-nav-end) and, if a place title is shown (width > 0), its end (position like
// PLACE_LEFT plus width); without a title the second value falls far below zero via (1px − min(1px, width)) · 100000
/** Left edge of the place title (PlaceBar): flush with the content, at least to the right of the arrows. */
export const PLACE_LEFT = 'max(calc(var(--main-left, 0px) + 12px), calc(var(--tb-nav-end, 0px) + 6px))'
const PLACE_END = `calc(${PLACE_LEFT} + var(--tb-place-w, 0px))`
const HEADER_LEAD_WIDTH = `max(0px, calc(var(--tb-nav-end, 0px) - var(--main-left, 0px)), calc(${PLACE_END} - var(--main-left, 0px) - (1px - min(1px, var(--tb-place-w, 0px))) * 100000))`
