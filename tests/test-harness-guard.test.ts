// Test instances must not start a real harness: only the stand-in harness, real ones only with explicit opt-in
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { guardHarnessCmd, testHarnessBinary } from '../src/main/harness/util'

const fake = resolve(__dirname, '../scripts/fake-harness')

describe('block for real harnesses in test instances', () => {
  it('without test mode: unchanged', () => {
    expect(testHarnessBinary('claude', {})).toBeUndefined()
    expect(guardHarnessCmd('/opt/bin/claude', {})).toBe('/opt/bin/claude')
  })
  it('test mode without stand-in folder: blocked, also the fallback "claude" from PATH', () => {
    const env = { LEITSTAND_TEST: '1' }
    expect(testHarnessBinary('claude', env)).toBeNull()
    expect(() => guardHarnessCmd('claude', env)).toThrow(/blocked/)
    expect(() => guardHarnessCmd('/usr/local/bin/codex', env)).toThrow(/blocked/)
  })
  it('test mode with stand-in folder: always the stand-in harness, never the saved or found path', () => {
    const env = { LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: fake }
    expect(guardHarnessCmd('/Users/x/.local/bin/claude', env)).toBe(join(fake, 'claude'))
    expect(testHarnessBinary('opencode', env)).toBe(join(fake, 'opencode'))
  })
  it('other programs (git, ssh) stay untouched; real runs only with opt-in', () => {
    expect(guardHarnessCmd('/usr/bin/git', { LEITSTAND_TEST: '1' })).toBe('/usr/bin/git')
    expect(guardHarnessCmd('/opt/claude', { LEITSTAND_TEST: '1', LEITSTAND_ALLOW_REAL_HARNESS: '1' })).toBe('/opt/claude')
    expect(testHarnessBinary('claude', { LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: 'relativ' })).toBeNull()
  })
  it('stand-in CLI created by tests in the temp folder stays allowed, a link to a real CLI does not', () => {
    const env = { LEITSTAND_TEST: '1' }
    const d = mkdtempSync(join(tmpdir(), 'guard-'))
    writeFileSync(join(d, 'claude'), '#!/bin/sh\n', { mode: 0o755 })
    expect(guardHarnessCmd(join(d, 'claude'), env)).toBe(join(d, 'claude'))
    const l = mkdtempSync(join(tmpdir(), 'guard-l-'))
    symlinkSync('/bin/echo', join(l, 'codex'))
    expect(() => guardHarnessCmd(join(l, 'codex'), env)).toThrow(/blocked/)
  })
})
