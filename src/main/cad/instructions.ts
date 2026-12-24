// Building instructions as pages for the PDF, with the texts of the viewer so that both say the same
import { fillSizes, hasFixedSizes, otherSizes, partList } from '@shared/model-steps'
import type { ModelInfo } from '@shared/model3d'
import { translator } from '../../cad/viewer-text'

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export const INSTRUCTIONS_CSS = `
.guide{page:guide;break-before:page;font:10.5pt/1.45 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1d1d21}
.guide h1{font-size:20pt;margin:0 0 1mm;line-height:1.2}.guide h2{font-size:12pt;margin:6mm 0 1.5mm}
.guide .sub{color:#6b6b73;margin:0 0 4mm}
.guide table{border-collapse:collapse;width:100%}.guide td{border-top:.2mm solid #d5d5d3;padding:1.4mm 3mm 1.4mm 0;vertical-align:top}
.guide td:first-child{width:22mm;font-weight:600}.guide td:last-child{color:#6b6b73;text-align:right;padding-right:0}
.guide section{display:grid;grid-template-columns:104mm 1fr;gap:7mm;break-inside:avoid;border-top:.2mm solid #d5d5d3;padding:5mm 0}
.guide section img{width:104mm;display:block}.guide section.plain{display:block}
.guide section h2{margin:0 0 1.5mm}.guide section b{color:#d9822b}.guide p{margin:0 0 2.5mm;white-space:pre-line}
.guide ul{margin:0 0 2.5mm;padding-left:4.5mm}.guide .care{background:#fbf0df;border-left:.8mm solid #dc9a2c;padding:2mm 3mm}`

/** pictures: one JPEG per step in base64; none if this device cannot draw 3D */
export function instructionPages(info: ModelInfo, pictures: string[], lang: 'de' | 'en'): string {
  const { steps, materials = [], tools = [], minutes } = info.steps!
  const t = translator(lang)
  const num = (n: number): string => n.toLocaleString(lang, { maximumFractionDigits: 1 })
  const e = (s: string): string => escapeHtml(fillSizes(s, info.sizes, num))
  const other = otherSizes(info.steps!, info.sizes)
  const stale = (is: boolean): string =>
    other && is ? `<p class="care">${escapeHtml(t('Written for {sizes}. Sizes in the text can be wrong now, the list of parts is right.').replace('{sizes}', other.map((x) => `${x.label} ${num(x.value)} ${x.unit}`.trim()).join(', ')))}</p>` : ''
  const table = (title: string, rows: string[][]): string => (rows.length ? `<h2>${e(t(title))}</h2><table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>` : '')
  const sub = [t('{n} steps').replace('{n}', String(steps.length)), minutes ? t('about {n} min of work').replace('{n}', num(minutes)) : ''].filter(Boolean).join(' · ')
  return `<div class="guide"><h1>${escapeHtml(info.title)}</h1><p class="sub">${escapeHtml(sub)}</p>${stale(materials.some(hasFixedSizes))}${table('Parts', partList(info).map((p) => [`${p.count}×`, escapeHtml(p.name), `${p.size.map(num).join(' × ')} mm`]))}${table('Material', materials.map((m) => [e(m.amount ?? ''), e(m.name), e(m.note ?? '')]))}${tools.length ? `<h2>${e(t('Tools'))}</h2><p>${tools.map(e).join(', ')}</p>` : ''}</div><div class="guide">${steps
    .map((s, i) => {
      const words = `<div><h2><b>${i + 1}</b> ${e(s.title)}</h2>${stale(hasFixedSizes(s))}<p>${e(s.text)}</p>${s.uses?.length ? `<ul>${s.uses.map((x) => `<li>${e(x)}</li>`).join('')}</ul>` : ''}${s.warning ? `<p class="care">${e(s.warning)}</p>` : ''}</div>`
      return pictures[i] ? `<section><img src="data:image/jpeg;base64,${pictures[i]}">${words}</section>` : `<section class="plain">${words}</section>`
    })
    .join('')}</div>`
}
