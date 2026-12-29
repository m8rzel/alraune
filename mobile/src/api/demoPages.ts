// Pages of the demo mode's artifacts: real-looking results, so opening one without a Mac shows what the app is for.
import { t } from '@/i18n'

const esc = (text: string) => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)
const x = (key: string) => esc(t(key))

const page = (title: string, css: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
:root{color-scheme:light dark;--bg:#fff;--card:#f5f5f6;--line:#e2e2e5;--ink:#111113;--muted:#5f5f67;--accent:#3e63ff;--soft:#dfe5ff;--ok:#177a45}
@media(prefers-color-scheme:dark){:root{--bg:#1b1b1e;--card:#232327;--line:#35353b;--ink:#ededef;--muted:#a3a3ab;--accent:#7b93ff;--soft:#2b335c;--ok:#2fbf71}}
*{box-sizing:border-box;margin:0}body{font:15px/1.45 -apple-system,system-ui,sans-serif;background:var(--bg);color:var(--ink);padding:20px 18px 40px}
h1{font-size:26px;letter-spacing:-.02em;line-height:1.15}.sub{color:var(--muted);margin:6px 0 20px}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:12px}
h2{font-size:15px;margin-bottom:12px}${css}</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`

/** Weekly dashboard with key figures, a line chart and bars. */
function usageDashboard(title: string): string {
  const kpi = (value: string, label: string, delta: string) => `<div class="card kpi"><b>${value}</b><span>${x(label)}</span><i>${delta}</i></div>`
  const row = (name: string, percent: number) => `<div class="row"><span>${esc(name)}</span><em>${percent}&nbsp;%</em><div class="bar"><div style="width:${percent}%"></div></div></div>`
  return page(
    title,
    `.kpis{display:grid;grid-template-columns:1fr 1fr;gap:12px}.kpi{margin:0}.kpi b{display:block;font-size:30px;letter-spacing:-.03em;line-height:1.1}.kpi span{color:var(--muted);font-size:13px;display:block;margin-top:4px}.kpi i{font-style:normal;color:var(--ok);font-size:13px;font-weight:600}
.kpis+.card{margin-top:12px}svg{display:block;width:100%;height:auto}.days{display:flex;justify-content:space-between;color:var(--muted);font-size:12px;margin-top:8px}
.row{display:grid;grid-template-columns:1fr auto;gap:6px;margin-top:14px}.row em{font-style:normal;color:var(--muted)}.bar{grid-column:1/3;height:8px;border-radius:4px;background:var(--line);overflow:hidden}.bar div{height:100%;border-radius:4px;background:var(--accent)}`,
    `<p class="sub">${x('This week · sample data')}</p>
<div class="kpis">${kpi('48', 'Tasks done', '+12')}${kpi('6', 'Questions answered', '+2')}${kpi('19 h', 'Agent working time', '+3 h')}${kpi('31', 'Files changed', '+9')}</div>
<div class="card"><h2>${x('Tasks per day')}</h2><svg viewBox="0 0 320 130" role="img" aria-label="${x('Tasks per day')}"><path d="M0 100L53 82L106 90L160 56L213 62L266 30L320 18V130H0Z" fill="var(--soft)"/><path d="M0 100L53 82L106 90L160 56L213 62L266 30L320 18" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/><circle cx="314" cy="19" r="5" fill="var(--accent)"/></svg>
<div class="days">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<span>${x(d)}</span>`).join('')}</div></div>
<div class="card"><h2>${x('Where the time went')}</h2>${row(t('Website'), 42)}${row(t('Shop'), 33)}${row(t('Podcast'), 25)}</div>`
  )
}

/** Overview of app screens as small drawings. */
function screensOverview(title: string): string {
  const line = (width: number, strong = false) => `<div class="l${strong ? ' s' : ''}" style="width:${width}%"></div>`
  const item = (dot = '') => `<div class="it"><div class="ic"></div><div>${line(90)}${line(55)}</div>${dot}</div>`
  const phone = (label: string, body: string) => `<figure><div class="ph">${body}</div><figcaption>${x(label)}</figcaption></figure>`
  return page(
    title,
    `.g{display:grid;grid-template-columns:1fr 1fr;gap:20px 14px}figure{margin:0}figcaption{text-align:center;color:var(--muted);font-size:13px;margin-top:8px}.ph{height:270px;border:1px solid var(--line);border-radius:26px;background:var(--card);padding:26px 13px 13px;display:flex;flex-direction:column;gap:11px}
.l{height:6px;border-radius:3px;background:var(--line);margin:3px 0}.l.s{height:11px;background:var(--ink)}.box{background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:9px}.it{display:grid;grid-template-columns:22px 1fr 7px;gap:8px;align-items:center}.ic{width:22px;height:22px;border-radius:7px;background:var(--soft)}.d{width:7px;height:7px;border-radius:50%;background:#f5a524}.btn{height:24px;border-radius:12px;background:var(--accent);margin-top:8px}.me{align-self:flex-end;width:65%;background:var(--soft);border-radius:12px;padding:8px}.sp{flex:1}`,
    `<p class="sub">${x('Four screens, light and dark')}</p><div class="g">
${phone('Home', `${line(70, true)}<div class="box">${line(60)}${line(30)}</div>${item('<div class="d"></div>')}${item('<div class="d"></div>')}${item()}`)}
${phone('Decision', `${line(50, true)}<div class="me">${line(100)}</div>${line(95)}${line(80)}<div class="box">${line(90)}${line(60)}<div class="btn"></div></div>`)}
${phone('Projects', `${line(60, true)}${item()}${item()}${item()}${item()}${item()}`)}
${phone('Devices', `${line(55, true)}<div class="box">${item()}${line(80)}</div><div class="box">${item()}${line(65)}</div><div class="sp"></div><div class="btn"></div>`)}
</div>`
  )
}

export function demoArtifactPage(artifactId: string, title: string): string {
  if (artifactId === 'a-screens') return screensOverview(title)
  if (artifactId === 'a-quota') return usageDashboard(title)
  return page(title, '', `<p class="sub">${x('Sample preview in demo mode')}</p>`)
}
