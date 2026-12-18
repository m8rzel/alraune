// Test-Instanzen dürfen keine echte Harness starten: nur die Ersatz-Harness, echte nur mit ausdrücklicher Freischaltung
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { guardHarnessCmd, testHarnessBinary } from '../src/main/harness/util'

const fake = resolve(__dirname, '../scripts/fake-harness')

describe('Sperre für echte Harnesses in Test-Instanzen', () => {
  it('ohne Testmodus: unverändert', () => {
    expect(testHarnessBinary('claude', {})).toBeUndefined()
    expect(guardHarnessCmd('/opt/bin/claude', {})).toBe('/opt/bin/claude')
  })
  it('Testmodus ohne Ersatz-Ordner: gesperrt, auch der Fallback „claude“ aus PATH', () => {
    const env = { LEITSTAND_TEST: '1' }
    expect(testHarnessBinary('claude', env)).toBeNull()
    expect(() => guardHarnessCmd('claude', env)).toThrow(/gesperrt/)
    expect(() => guardHarnessCmd('/usr/local/bin/codex', env)).toThrow(/gesperrt/)
  })
  it('Testmodus mit Ersatz-Ordner: immer die Ersatz-Harness, nie der gespeicherte oder gefundene Pfad', () => {
    const env = { LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: fake }
    expect(guardHarnessCmd('/Users/x/.local/bin/claude', env)).toBe(join(fake, 'claude'))
    expect(testHarnessBinary('opencode', env)).toBe(join(fake, 'opencode'))
  })
  it('andere Programme (git, ssh) bleiben unberührt; echte Läufe nur mit Freischaltung', () => {
    expect(guardHarnessCmd('/usr/bin/git', { LEITSTAND_TEST: '1' })).toBe('/usr/bin/git')
    expect(guardHarnessCmd('/opt/claude', { LEITSTAND_TEST: '1', LEITSTAND_ALLOW_REAL_HARNESS: '1' })).toBe('/opt/claude')
    expect(testHarnessBinary('claude', { LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: 'relativ' })).toBeNull()
  })
  it('von Tests im Temp-Ordner angelegte Ersatz-CLI bleibt erlaubt, eine Verknüpfung auf eine echte CLI nicht', () => {
    const env = { LEITSTAND_TEST: '1' }
    const d = mkdtempSync(join(tmpdir(), 'guard-'))
    writeFileSync(join(d, 'claude'), '#!/bin/sh\n', { mode: 0o755 })
    expect(guardHarnessCmd(join(d, 'claude'), env)).toBe(join(d, 'claude'))
    const l = mkdtempSync(join(tmpdir(), 'guard-l-'))
    symlinkSync('/bin/echo', join(l, 'codex'))
    expect(() => guardHarnessCmd(join(l, 'codex'), env)).toThrow(/gesperrt/)
  })
})
