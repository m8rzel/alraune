// Druckseite eines Designs (für den PDF-Export): je Board eine benannte Seite in Boardgröße. Das Protokoll liefert sie
// unter leitstand-artifact://<id>/@v<n>/?ls-print=1 aus – gleicher Ursprung wie die Boards, sonst druckt Chromium
// breitere Boards in fremden iframes leer.
import { designGroups, type DesignManifest } from '@shared/api/hub'

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** title wird „__ls_ready“, sobald alle Boards geladen sind */
export function printPageHtml(m: DesignManifest): string {
  const boards = designGroups(m.boards).flatMap((g) => g.boards)
  const pages = boards
    .map((b, i) => `@page p${i} { size: ${b.width}px ${b.height}px; margin: 0 }\n.p${i} { page: p${i}; width: ${b.width}px; height: ${b.height}px }`)
    .join('\n')
  const body = boards
    .map((b, i) => `<div class="page p${i}"><iframe src="boards/${encodeURIComponent(b.id)}.html" width="${b.width}" height="${b.height}" title="${esc(b.name)}"></iframe></div>`)
    .join('')
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${esc(m.title)}</title><style>
html,body{margin:0;padding:0;background:#fff}
.page{overflow:hidden;break-after:page}.page:last-child{break-after:auto}
iframe{border:0;display:block}
${pages}
</style></head><body>${body}<script>
(function(){var f=[].slice.call(document.querySelectorAll('iframe')),n=0;
var css='*,*::before,*::after{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}';
function one(e){try{var d=e&&e.target.contentDocument;if(d){var s=d.createElement('style');s.textContent=css;(d.head||d.documentElement).appendChild(s)}}catch(x){}
if(++n>=f.length)setTimeout(function(){document.title='__ls_ready'},300)}
if(!f.length)one();f.forEach(function(x){x.addEventListener('load',one,{once:true})})})()
</script></body></html>`
}
