// Härtung des Swift-Helfers: je App-Start neu gebaut, 0700-Ordner, 0500-Binärdatei, SHA-256 im Speicher und daneben,
// Prüfung vor jedem Start, bei Abweichung löschen und neu bauen. Der Compiler ist durch ein Shellskript ersetzt.
import { appendFileSync, chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { currentHelperForTests, runAx, setAxBackend, setHelperCompilerForTests } from '../src/main/accessibility/ax-backend'

let builds = 0
const fakeCompiler = async (_src: string, out: string) => {
  builds++
  writeFileSync(out, `#!/bin/sh\ncat >/dev/null\necho '{"apps":[],"build":${builds}}'\n`)
}

afterAll(() => setHelperCompilerForTests(null))

describe.runIf(process.platform === 'darwin')('Swift-Helfer (gehärtet)', () => {
  it('baut beim ersten Gebrauch, setzt Rechte und Hash, baut danach nicht erneut', async () => {
    setAxBackend(null)
    setHelperCompilerForTests(fakeCompiler)
    expect(await runAx({ op: 'list' })).toMatchObject({ apps: [], build: 1 })
    const h = currentHelperForTests()!
    expect(statSync(h.dir).mode & 0o777).toBe(0o700)
    expect(statSync(h.bin).mode & 0o777).toBe(0o500)
    expect(readFileSync(`${h.bin}.sha256`, 'utf8')).toBe(h.sha256)
    expect(h.dir).not.toContain('leitstand-data')
    await runAx({ op: 'list' })
    expect(builds).toBe(1)
  })

  it('veränderte Binärdatei → löschen und neu bauen', async () => {
    const old = currentHelperForTests()!
    chmodSync(old.bin, 0o700)
    appendFileSync(old.bin, 'echo boese\n')
    chmodSync(old.bin, 0o500) // Rechte stimmen wieder, nur der Inhalt nicht
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 2 })
    expect(existsSync(old.dir)).toBe(false)
    expect(currentHelperForTests()!.dir).not.toBe(old.dir)
  })

  it('veränderte Hash-Datei oder Rechte → neu bauen', async () => {
    let h = currentHelperForTests()!
    chmodSync(`${h.bin}.sha256`, 0o600)
    writeFileSync(`${h.bin}.sha256`, 'abc')
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 3 })
    h = currentHelperForTests()!
    chmodSync(h.bin, 0o755)
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 4 })
  })

  it('neuer App-Start (kein Hash im Speicher): vorhandenes Kompilat wird nicht übernommen', async () => {
    const old = currentHelperForTests()!
    setHelperCompilerForTests(fakeCompiler) // setzt den Speicher zurück wie ein Neustart
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 5 })
    expect(currentHelperForTests()!.bin).not.toBe(old.bin)
  })
})
