import { describe, expect, it, vi } from 'vitest'
import { detectDelimiter, parseCsv } from '../src/renderer/src/lib/csv'

vi.mock('electron', () => ({ protocol: {} }))
const { mimeFor, cspFor } = await import('../src/main/artifact-protocol')

describe('CSV preview', () => {
  it('detects comma, semicolon and tab', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n')).toBe(',')
    expect(detectDelimiter('Name;Betrag;Datum\nMüller;1,50;01.02.2026\nSchmidt;2,75;03.02.2026\n')).toBe(';')
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t')
    // commas inside quotes do not count
    expect(detectDelimiter('"a,b,c";d\n"x,y";z\n')).toBe(';')
  })
  it('reads quotes, doubled quotes and line breaks in a field', () => {
    const r = parseCsv('\uFEFFname,notiz\r\n"Meier, Hans","sagt ""hallo""\nund tschüss"\r\nx,\n')
    expect(r.rows).toEqual([
      ['name', 'notiz'],
      ['Meier, Hans', 'sagt "hallo"\nund tschüss'],
      ['x', '']
    ])
    expect(r.truncated).toBe(false)
  })
  it('last line without line break and empty file', () => {
    expect(parseCsv('a;b\n1;2').rows).toEqual([['a', 'b'], ['1', '2']])
    expect(parseCsv('').rows).toEqual([])
  })
  it('truncates to maxRows and reports more rows', () => {
    const text = ['h1,h2', ...Array.from({ length: 50 }, (_, i) => `${i},${i * 2}`)].join('\n') + '\n'
    const r = parseCsv(text, 11)
    expect(r.rows).toHaveLength(11)
    expect(r.rows[10]).toEqual(['9', '18'])
    expect(r.truncated).toBe(true)
    expect(parseCsv(text, 51).truncated).toBe(false)
  })
})

describe('Artifact scheme: Content-Type', () => {
  it('CSV as text, PDF as PDF with strict CSP', () => {
    expect(mimeFor('/x/daten.csv')).toBe('text/csv; charset=utf-8')
    expect(mimeFor('/x/DATEN.TSV')).toBe('text/tab-separated-values; charset=utf-8')
    expect(mimeFor('/x/bericht.pdf')).toBe('application/pdf')
    expect(cspFor('/x/bericht.pdf')).toBe("default-src 'none'")
    // normal pages: libraries, fonts and network via https (three.js, GSAP …); live pages without network
    expect(cspFor('/x/index.html')).toMatch(/script-src [^;]*https:/)
    expect(cspFor('/x/index.html')).toMatch(/connect-src [^;]*https:/)
    expect(cspFor('/x/index.html', true)).toContain("connect-src 'none'")
    expect(cspFor('/x/index.html', true)).not.toContain('https:')
  })
})
