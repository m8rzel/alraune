// Page that shows a PDF on Android (components/PdfPages.tsx): empty sheets in the right size, which ask the app for their
// picture when they come into view and give it back when they are far away.
import { doubleTapSource, zoomAtSource } from './webZoom'

export interface PdfPageSize {
  width: number
  height: number
}

export function pdfViewer(pages: PdfPageSize[], look: { bg: string; top: number; bottom: number }): string {
  const sheets = pages.map((p, i) => `<div class="sheet" data-i="${i}" style="aspect-ratio:${Math.max(1, p.width)}/${Math.max(1, p.height)}"></div>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=6">
<style>
html,body{margin:0;background:${look.bg}}
body{padding:${look.top}px 8px ${look.bottom}px;display:flex;flex-direction:column;gap:8px}
.sheet{background:#fff;overflow:hidden}
img{display:block;width:100%;height:100%}
</style></head><body>${sheets}<script>
(function () {
  ${zoomAtSource}
  ${doubleTapSource}
  lsDoubleTap(document, lsZoomAt)
  var near = {}
  window.__lsPdfPage = function (i, data) {
    var el = document.querySelector('[data-i="' + i + '"]')
    if (!el || !near[i] || !data) return
    var img = new Image()
    img.alt = ''
    img.src = 'data:image/jpeg;base64,' + data
    el.replaceChildren(img)
  }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      var i = Number(en.target.dataset.i)
      if (en.isIntersecting === !!near[i]) return
      near[i] = en.isIntersecting
      if (near[i]) window.ReactNativeWebView.postMessage(JSON.stringify({ __lsPdf: 1, page: i }))
      else en.target.replaceChildren()
    })
  }, { rootMargin: '100% 0px' })
  document.querySelectorAll('.sheet').forEach(function (el) { io.observe(el) })
})()
</script></body></html>`
}

/** Hands the page its picture (Base64 JPEG); null: it could not be drawn and stays white. */
export const pdfPageScript = (index: number, data: string | null): string => `window.__lsPdfPage && window.__lsPdfPage(${index}, ${JSON.stringify(data)}); true;`

/** The page number a message asks for, or null. */
export function parsePdfMessage(m: unknown, count: number): number | null {
  if (!m || typeof m !== 'object') return null
  const o = m as { __lsPdf?: unknown; page?: unknown }
  return o.__lsPdf === 1 && typeof o.page === 'number' && Number.isInteger(o.page) && o.page >= 0 && o.page < count ? o.page : null
}
