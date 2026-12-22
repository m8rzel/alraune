// Import: the same server from two sources (duplicate only within the scan). If the original is not imported
// (deselected or saving failed), the duplicate may be imported as a substitute – never both.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initContext } from '../src/main/context'
import { applyImport, type ImportContext, scanImportCandidates } from '../src/main/hub/connector-import'
import { listConnectors, setSecretCipher } from '../src/main/hub/connectors'

let ctx: ImportContext

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-impdup-')), deviceName: 'Test' })
  const home = mkdtempSync(join(tmpdir(), 'leitstand-home-'))
  mkdirSync(join(home, '.codex'), { recursive: true })
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'echo-test': { command: 'echo', args: ['hallo'], env: { TEST_TOKEN: 'geheim-a' } } } }))
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.echo-test]\ncommand = "echo"\nargs = ["hallo"]\n\n[mcp_servers.anderer]\ncommand = "cat"\n')
  ctx = { home, projectPaths: [], env: {} }
})
afterEach(() => setSecretCipher(null))

describe('Duplicates within a scan', () => {
  it('marks the second source as a duplicate in the scan', () => {
    const dup = scanImportCandidates(ctx).find((c) => c.source === 'codex' && c.originalName === 'echo-test')!
    expect(dup).toMatchObject({ status: 'duplicate', duplicateOf: 'echo-test', duplicateInScan: true })
  })

  it('both selected: only the original is imported', () => {
    const res = applyImport(scanImportCandidates(ctx).map((c) => c.id), ctx)
    expect(res.imported.map((c) => c.name).sort()).toEqual(['anderer', 'echo-test'])
    expect(res.skipped.map((s) => s.reason)).toEqual(['Schon übernommen als „echo-test“'])
  })

  it('original deselected: duplicate is imported as a substitute', () => {
    const dup = scanImportCandidates(ctx).find((c) => c.source === 'codex' && c.originalName === 'echo-test')!
    const res = applyImport([dup.id], ctx)
    expect(res.imported.map((c) => c.name)).toEqual(['echo-test'])
    expect(listConnectors().map((c) => c.name)).toEqual(['echo-test'])
  })

  it('original fails to save: duplicate steps in, no duplication', () => {
    setSecretCipher({
      encrypt: () => {
        throw new Error('Verschlüsselung ist nicht verfügbar')
      },
      decrypt: (s) => s
    })
    const res = applyImport(scanImportCandidates(ctx).map((c) => c.id), ctx)
    expect(res.skipped.map((s) => s.reason)).toEqual(['Verschlüsselung ist nicht verfügbar'])
    expect(listConnectors().map((c) => c.name).sort()).toEqual(['anderer', 'echo-test'])
    // scan again: everything already there
    expect(scanImportCandidates(ctx).filter((c) => c.status === 'new')).toEqual([])
  })
})
