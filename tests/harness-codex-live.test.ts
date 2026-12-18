// Echter Kurztest gegen die installierte Codex-CLI (Login des Nutzers). Läuft nur mit LEITSTAND_LIVE=1 und LEITSTAND_ALLOW_REAL_HARNESS=1:
//   LEITSTAND_LIVE=1 LEITSTAND_ALLOW_REAL_HARNESS=1 npm test -- tests/harness-codex-live.test.ts
// Zwei Züge: Datei anlegen, dann per resume nachfragen (prüft Sitzungs-Fortsetzung).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodexAdapter } from '../src/main/harness/codex'
import type { HarnessEvent, HarnessRunInput } from '../src/main/harness/types'

async function collect(run: { events: AsyncIterable<HarnessEvent> }): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = []
  for await (const e of run.events) {
    out.push(e)
    if (!(e.type === 'text' && e.partial)) console.log('[codex] event:', JSON.stringify(e).slice(0, 300))
  }
  return out
}

describe.skipIf(!process.env.LEITSTAND_LIVE || process.env.LEITSTAND_ALLOW_REAL_HARNESS !== '1')('Codex live', () => {
  it('legt eine Datei an und setzt die Sitzung fort', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-codex-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    writeFileSync(join(dir, 'README.md'), '# Test\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
    const adapter = new CodexAdapter()
    const info = await adapter.detect()
    console.log('[codex] detect:', JSON.stringify(info))
    const base: HarnessRunInput = {
      threadId: 'thr_live',
      projectId: 'prj_live',
      location: { kind: 'local', cwd: dir },
      prompt: 'Lege die Datei hallo.txt mit dem Inhalt Hallo an. Antworte danach nur mit: fertig',
      systemContext: 'Du bist ein Test-Thread im Leitstand. Antworte knapp auf Deutsch.',
      mcp: { url: '', token: '' },
      // Modell aus der Erkennung (der Standard in ~/.codex/config.toml kann für das Abo gesperrt sein)
      model: process.env.LEITSTAND_LIVE_CODEX_MODEL || null // null → Adapter wählt ein freigegebenes Modell
    }
    const ev1 = await collect(adapter.start(base))
    const session = ev1.find((e) => e.type === 'session') as { sessionId: string } | undefined
    expect(session).toBeTruthy()
    expect(ev1.some((e) => e.type === 'result' && !e.isError)).toBe(true)
    expect(existsSync(join(dir, 'hallo.txt'))).toBe(true)
    console.log('[codex] hallo.txt:', JSON.stringify(readFileSync(join(dir, 'hallo.txt'), 'utf8')))

    const ev2 = await collect(adapter.start({ ...base, prompt: 'Wie hieß die Datei, die du eben angelegt hast? Nur den Dateinamen.', resumeSessionId: session!.sessionId }))
    const answer = ev2.filter((e) => e.type === 'text' && !e.partial).map((e) => (e as { text: string }).text).join(' ')
    console.log('[codex] Antwort nach resume:', answer)
    expect(answer).toContain('hallo.txt')
  }, 300000)
})
