// Import: gleicher Server aus zwei Quellen (Dublette nur innerhalb des Scans). Wird das Original nicht übernommen
// (abgewählt oder Speichern gescheitert), darf die Dublette ersatzweise übernommen werden – nie beide.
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

describe('Dubletten innerhalb eines Scans', () => {
  it('markiert die zweite Quelle als Dublette im Scan', () => {
    const dup = scanImportCandidates(ctx).find((c) => c.source === 'codex' && c.originalName === 'echo-test')!
    expect(dup).toMatchObject({ status: 'duplicate', duplicateOf: 'echo-test', duplicateInScan: true })
  })

  it('beide gewählt: nur das Original wird übernommen', () => {
    const res = applyImport(scanImportCandidates(ctx).map((c) => c.id), ctx)
    expect(res.imported.map((c) => c.name).sort()).toEqual(['anderer', 'echo-test'])
    expect(res.skipped.map((s) => s.reason)).toEqual(['Schon übernommen als „echo-test“'])
  })

  it('Original abgewählt: Dublette wird ersatzweise übernommen', () => {
    const dup = scanImportCandidates(ctx).find((c) => c.source === 'codex' && c.originalName === 'echo-test')!
    const res = applyImport([dup.id], ctx)
    expect(res.imported.map((c) => c.name)).toEqual(['echo-test'])
    expect(listConnectors().map((c) => c.name)).toEqual(['echo-test'])
  })

  it('Original scheitert beim Speichern: Dublette springt ein, kein Duplikat', () => {
    setSecretCipher({
      encrypt: () => {
        throw new Error('Verschlüsselung ist nicht verfügbar')
      },
      decrypt: (s) => s
    })
    const res = applyImport(scanImportCandidates(ctx).map((c) => c.id), ctx)
    expect(res.skipped.map((s) => s.reason)).toEqual(['Verschlüsselung ist nicht verfügbar'])
    expect(listConnectors().map((c) => c.name).sort()).toEqual(['anderer', 'echo-test'])
    // erneuter Scan: alles schon da
    expect(scanImportCandidates(ctx).filter((c) => c.status === 'new')).toEqual([])
  })
})
