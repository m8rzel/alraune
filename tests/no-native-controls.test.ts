// Wächter: Im Renderer keine nativen Auswahllisten, Kontrollkästchen/Radios, Datums-/Zeit-/Zahl-/Farbfelder
// und keine Browser-Dialoge (confirm/alert/prompt). Ersatz liegt in src/renderer/src/components/controls.tsx.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', 'src', 'renderer', 'src')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(tsx|ts)$/.test(n) ? [p] : []
  })
}

const RULES: [RegExp, string][] = [
  [/<select\b/, 'natives <select> – Select aus components/controls.tsx nutzen'],
  [/<datalist\b/, 'native Vorschlagsliste (datalist) – Combobox aus controls.tsx nutzen'],
  [/type=["'](checkbox|radio)["']/, 'natives Kontrollkästchen/Radio – Checkbox bzw. Radio aus controls.tsx nutzen'],
  [/type=["'](date|time|datetime-local|month|week|number|range|color)["']/, 'natives Datums-/Zeit-/Zahl-/Farbfeld – eigene Komponente nutzen (z. B. TimeSelect)'],
  [/(^|[^.\w])(window\.)?(confirm|alert|prompt)\(/, 'Browser-Dialog – confirmDialog aus controls.tsx bzw. toast nutzen']
]

describe('Renderer ohne native Bedienelemente', () => {
  it('nutzt überall die eigenen Komponenten', () => {
    const hits: string[] = []
    for (const f of files(ROOT)) {
      const rel = relative(ROOT, f)
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          // Kommentare zählen nicht
          const code = line.replace(/\/\*.*?(\*\/|$)/g, '').replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '')
          for (const [re, why] of RULES) if (re.test(code)) hits.push(`${rel}:${i + 1}: ${why}`)
        })
    }
    // Mehrzeiliges JSX: <input … list=…> über den ganzen Dateitext
    for (const f of files(ROOT)) {
      const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      if (/<input\b[^>]*\slist=/.test(text)) hits.push(`${relative(ROOT, f)}: <input list=…> – Combobox aus controls.tsx nutzen`)
    }
    expect(hits).toEqual([])
  })
})
