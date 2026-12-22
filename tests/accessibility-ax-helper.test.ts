// Hardening of the Swift helper: rebuilt per app start, 0700 folder, 0500 binary, SHA-256 in memory and next to it,
// check before every start, on mismatch delete and rebuild. The compiler is replaced by a shell script.
import { appendFileSync, chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { currentHelperForTests, runAx, setAxBackend, setHelperCompilerForTests } from '../src/main/accessibility/ax-backend'

let builds = 0
const fakeCompiler = async (_src: string, out: string) => {
  builds++
  writeFileSync(out, `#!/bin/sh\ncat >/dev/null\necho '{"apps":[],"build":${builds}}'\n`)
}

afterAll(() => setHelperCompilerForTests(null))

describe.runIf(process.platform === 'darwin')('Swift helper (hardened)', () => {
  it('builds on first use, sets permissions and hash, does not build again afterwards', async () => {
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

  it('modified binary → delete and rebuild', async () => {
    const old = currentHelperForTests()!
    chmodSync(old.bin, 0o700)
    appendFileSync(old.bin, 'echo boese\n')
    chmodSync(old.bin, 0o500) // permissions are correct again, only the content is not
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 2 })
    expect(existsSync(old.dir)).toBe(false)
    expect(currentHelperForTests()!.dir).not.toBe(old.dir)
  })

  it('modified hash file or permissions → rebuild', async () => {
    let h = currentHelperForTests()!
    chmodSync(`${h.bin}.sha256`, 0o600)
    writeFileSync(`${h.bin}.sha256`, 'abc')
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 3 })
    h = currentHelperForTests()!
    chmodSync(h.bin, 0o755)
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 4 })
  })

  it('new app start (no hash in memory): existing compiled binary is not reused', async () => {
    const old = currentHelperForTests()!
    setHelperCompilerForTests(fakeCompiler) // resets memory like a restart
    expect(await runAx({ op: 'list' })).toMatchObject({ build: 5 })
    expect(currentHelperForTests()!.bin).not.toBe(old.bin)
  })
})
