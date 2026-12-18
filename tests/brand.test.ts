// Name und Zeichen: K1 bleibt das Original aus dem Design-Canvas, und sichtbar heißt die App nirgends mehr „Leitstand“.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { INTERNAL_NAME, MARK_OVER_INK, MARK_PATHS, PRODUCT_NAME } from '../src/shared/brand'

const root = join(__dirname, '..')

describe('Marke', () => {
  it('die Pfade von K1 sind genau die aus build/brand/konrad-k1.svg', () => {
    const svg = readFileSync(join(root, 'build/brand/konrad-k1.svg'), 'utf8')
    const ds = [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])
    expect(ds).toHaveLength(8)
    expect(ds.filter((_, i) => i % 2 === 0)).toEqual([...MARK_PATHS])
  })

  it('die Überzeichnung liegt auf dem Faden und ist länger als die Lücke', () => {
    const pts = (d: string) => d.match(/[\d.]+ [\d.]+/g)!
    const loop = new Set(pts(MARK_PATHS[0]))
    MARK_OVER_INK.forEach((d, i) => {
      expect(pts(d).every((p) => loop.has(p))).toBe(true)
      expect(pts(d).length).toBe(pts(MARK_PATHS[i + 1]).length + 4)
    })
  })

  it('Name sichtbar „Alraune“, intern „leitstand“', () => {
    expect(PRODUCT_NAME).toBe('Alraune')
    expect(INTERNAL_NAME).toBe('leitstand')
  })

  it('kein sichtbares „Leitstand“ mehr in Texten der App', () => {
    // Erlaubt: Bezeichner (LeitstandApi, probeLeitstand …), Kommentare und die festen internen Kennungen
    const internal = [/Leitstand-Projekte/, /GIT_(AUTHOR|COMMITTER)_NAME: 'Leitstand'/, /'Leitstand-Probe'/]
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(tsx?|html)$/.test(f) && !p.endsWith('shared/brand.ts'))
          readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (/^\s*(\/\/|\*|\/\*)/.test(line) || internal.some((r) => r.test(line))) return
              if (/(?<![A-Za-z_])Leitstand(?![A-Za-z_])/.test(line)) hits.push(`${p.slice(root.length + 1)}:${i + 1}`)
            })
      }
    }
    walk(join(root, 'src'))
    expect(hits).toEqual([])
  })

  it('der sichtbare Name steht nur in brand.ts: kein „Konrad“ oder „Alraune“ als fester Text', () => {
    // Erlaubt: Kommentare und die Liste der eigenen App-Namen, die die App-Steuerung nie bedient
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.tsx?$/.test(f) && !p.endsWith('shared/brand.ts'))
          readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (/^\s*(\/\/|\*|\/\*)/.test(line) || /^\s*'(alraune|konrad)',$/.test(line)) return
              if (/(?<![A-Za-z_])(Konrad|Alraune)(?![A-Za-z_])/.test(line.replace(/\/\/.*$/, ''))) hits.push(`${p.slice(root.length + 1)}:${i + 1}`)
            })
      }
    }
    walk(join(root, 'src'))
    expect(hits).toEqual([])
  })
})
