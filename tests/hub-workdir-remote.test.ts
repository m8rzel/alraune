import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseRemoteList, remoteListScript } from '../src/main/hub/workdir-remote'

const dirs: string[] = []
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'lst-remote-'))
  dirs.push(d)
  return d
}
const run = (dir: string) => parseRemoteList(execFileSync('/bin/sh', ['-c', remoteListScript(dir)], { encoding: 'utf8' }))

describe('Ablage am SSH-Ziel: Listen-Skript', () => {
  it('listet echte Dateien mit Größe und SHA-1, keine Symlinks, keine versteckten', () => {
    const w = tmp()
    const a = join(w, '.leitstand', 'artifacts')
    mkdirSync(a, { recursive: true })
    writeFileSync(join(a, 'bericht.html'), '<h1>x</h1>')
    writeFileSync(join(a, 'mit leer.md'), '# y')
    writeFileSync(join(a, '.versteckt'), 'z')
    writeFileSync(join(w, 'geheim'), 'nein')
    symlinkSync(join(w, 'geheim'), join(a, 'link.txt'))
    const list = run(w)
    expect(list.map((f) => f.name).sort()).toEqual(['bericht.html', 'mit leer.md'])
    const b = list.find((f) => f.name === 'bericht.html')!
    expect(b.size).toBe(10)
    expect(b.sha1).toBe(createHash('sha1').update('<h1>x</h1>').digest('hex'))
    expect(b.sha1).toMatch(/^[0-9a-f]{40}$/)
    expect(b.mtime).toBeGreaterThan(0)
  })

  it('liefert nichts, wenn die Ablage per Symlink nach außen zeigt oder fehlt', () => {
    const w = tmp()
    const fremd = tmp()
    writeFileSync(join(fremd, 'id_rsa'), 'geheim')
    mkdirSync(join(w, '.leitstand'))
    symlinkSync(fremd, join(w, '.leitstand', 'artifacts'))
    expect(run(w)).toEqual([])
    const w2 = tmp()
    const fremd2 = tmp()
    mkdirSync(join(fremd2, 'artifacts'))
    writeFileSync(join(fremd2, 'artifacts', 'a.txt'), 'x')
    symlinkSync(fremd2, join(w2, '.leitstand'))
    expect(run(w2)).toEqual([])
    expect(run(join(tmp(), 'gibt-es-nicht'))).toEqual([])
  })

  it('Parser verwirft kaputte Zeilen und Namen mit Schrägstrich', () => {
    const h = 'a'.repeat(40)
    expect(parseRemoteList(`5\t1\t${h}\tok.txt\nx\t1\t${h}\tbad\n5\t1\tkurz\tbad2\n5\t1\t${h}\tsub/x\n`)).toEqual([{ name: 'ok.txt', size: 5, mtime: 1, sha1: h }])
  })
})
