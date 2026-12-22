// Single pages of the server (return from payment, mock, company sign-in) in the look of alraune.work.
// Styles, fonts and images live under /konto/assets/brand/ (served by the account routes).

export const BRAND_ASSET_PREFIX = '/konto/assets/brand/'

/** Files under web/brand with their content type – only these are served */
export const BRAND_ASSETS: Readonly<Record<string, string>> = {
  'brand.css': 'text/css; charset=utf-8',
  'sg.woff2': 'font/woff2',
  'sm.woff2': 'font/woff2',
  'clouds.webp': 'image/webp',
  'torus.webp': 'image/webp',
  'k1.svg': 'image/svg+xml',
  'OFL.txt': 'text/plain; charset=utf-8', // license of the two fonts (SIL OFL 1.1) is served alongside
}

/** CSP for the single pages: only own styles, fonts and images; forms only to itself */
export const BRAND_PAGE_CSP =
  "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export type BrandMark = 'done' | 'off' | null

export interface BrandPage {
  title: string
  /** finished HTML (escaped by the caller) */
  body: string
  /** small line above the heading, e.g. "Alraune Cloud" */
  kicker?: string
  /** circle icon above the heading: check mark (done) or neutral (off) */
  mark?: BrandMark
  /** "Test payment" notice */
  testMode?: boolean
}

export function brandPage(p: BrandPage): string {
  const mark = p.mark === 'done' ? '<div class="done-mark" aria-hidden="true">✓</div>' : p.mark === 'off' ? '<div class="done-mark off" aria-hidden="true">–</div>' : ''
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${esc(p.title)} – Alraune</title>` +
    `<link rel="stylesheet" href="${BRAND_ASSET_PREFIX}brand.css"></head>` +
    `<body class="alraune"><header class="brand"><strong>Alraune</strong><span class="badge">${esc(p.kicker ?? 'Alraune Cloud')}</span></header>` +
    `<main class="solo"><img class="torus" src="${BRAND_ASSET_PREFIX}torus.webp" alt=""><section class="card">${mark}` +
    `<h1>${esc(p.title)}</h1>${p.testMode ? '<p class="test">Test payment – no money is charged</p>' : ''}${p.body}</section></main></body></html>`
  )
}
