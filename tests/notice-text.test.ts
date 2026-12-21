// Fertig-/Fehler-Hinweise eines Threads: ruhiger Satz, Titel ohne Markdown in Anführungszeichen; alte Meldungen mit
// Fettdruck im Satz werden beim Anzeigen umgeschrieben.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { calmNotice, displayTitle, failedHead, finishedHead, plainInline, plainTitle, stripFinishedHead } from '../src/shared/notice-text'

describe('Fertig-Hinweis', () => {
  it('entfernt Markdown aus dem Titel', () => {
    expect(plainTitle('**Startseite** **überarbeiten**')).toBe('Startseite überarbeiten')
    expect(plainTitle('*Login* `fixen` [hier](https://example.invalid)')).toBe('Login fixen hier')
    expect(plainTitle('## „Bericht“')).toBe('Bericht')
    expect(plainTitle('snake_case_name bleibt')).toBe('snake_case_name bleibt')
    expect(plainTitle('**halb offen')).toBe('halb offen')
    expect(plainTitle('  ')).toBe('Thread')
  })
  it('ruhiger Satz ohne Sternchen', () => {
    expect(finishedHead('**Startseite** **überarbeiten**')).toBe('„Startseite überarbeiten“ ist fertig.')
    expect(failedHead('Tests _reparieren_')).toBe('„Tests reparieren“ ist fehlgeschlagen:')
    expect(plainInline('**Fertig:** 3 Dateien `geändert`')).toBe('Fertig: 3 Dateien geändert')
  })
  it('alte Meldungen: Kopf abtrennen und ruhig umschreiben', () => {
    const old = '**Startseite** **überarbeiten** ist fertig.\n\nAlles **erledigt**.'
    expect(stripFinishedHead(old)).toBe('Alles **erledigt**.')
    expect(stripFinishedHead('„Startseite überarbeiten“ ist fertig.\n\nAlles erledigt.')).toBe('Alles erledigt.')
    expect(calmNotice(old)).toBe('„Startseite überarbeiten“ ist fertig.\n\nAlles **erledigt**.')
    expect(calmNotice('**Build** ist fehlgeschlagen: Exit 1')).toBe('„Build“ ist fehlgeschlagen: Exit 1')
    expect(calmNotice('Normale **Antwort**')).toBe('Normale **Antwort**')
  })
  it('Hauptprozess baut die Meldung nicht mehr mit Fettdruck', () => {
    const src = readFileSync(join(__dirname, '../src/main/threads/manager.ts'), 'utf8')
    expect(src).not.toMatch(/\*\*\$\{t\.title\}\*\*/)
    expect(src).toMatch(/finishedHead\(t\.title\)/)
    const notify = readFileSync(join(__dirname, '../src/main/threads/notify.ts'), 'utf8')
    expect(notify).toMatch(/plainTitle\(a\.thread\.title\)/)
  })
})

describe('Thread-Titel beim Anlegen', () => {
  it('manager.ts säubert den Titel mit plainInline', () => {
    const src = readFileSync(join(__dirname, '../src/main/threads/manager.ts'), 'utf8')
    expect(src).toMatch(/title: plainInline\(opts\.title\)\.trim\(\)/)
    expect(plainInline('**Startseite** **überarbeiten**')).toBe('Startseite überarbeiten')
  })
})

describe('alte Thread-Titel in der Anzeige', () => {
  it('displayTitle entfernt Sternchen, lässt leere Ergebnisse beim Original', () => {
    expect(displayTitle('**Startseite** **überarbeiten**')).toBe('Startseite überarbeiten')
    expect(displayTitle('Normaler Titel')).toBe('Normaler Titel')
    expect(displayTitle('**')).toBe('**')
  })
  it('threads.list und threads.get geben den gesäuberten Titel aus (Datenbank unverändert)', () => {
    const src = readFileSync(join(__dirname, '../src/main/threads/ipc.ts'), 'utf8')
    expect(src).toMatch(/return own\.map\(shown\)/)
    expect(src).toMatch(/\[\.\.\.own, \.\.\.loose\]\.map\(shown\)/)
    expect(src).toMatch(/thread: shown\(thread\)/)
  })
})

describe('Koordinator-Text ohne interne Kennungen', () => {
  it('entfernt Kennungen in Klammern, lässt Code, Links und nackte Kennungen stehen', async () => {
    const { hideInternalIds } = await import('../src/shared/notice-text')
    expect(hideInternalIds('Ich habe dem Thread „Notizen“ (thr_nxlipyraki0l) den Auftrag gegeben.')).toBe('Ich habe dem Thread „Notizen“ den Auftrag gegeben.')
    expect(hideInternalIds('Zwei Threads (thr_aaaaaaaaaaaa, thr_bbbbbbbbbbbb) laufen.')).toBe('Zwei Threads laufen.')
    expect(hideInternalIds('[Notizen](leitstand://thread/thr_nxlipyraki0l) ist fertig.')).toBe('[Notizen](leitstand://thread/thr_nxlipyraki0l) ist fertig.')
    expect(hideInternalIds('Befehl: `open (thr_abc123def456)` ausführen')).toBe('Befehl: `open (thr_abc123def456)` ausführen')
    const block = 'Beispiel:\n```\nthread (thr_abc123def456)\n```\nfertig (thr_abc123def456).'
    expect(hideInternalIds(block)).toBe('Beispiel:\n```\nthread (thr_abc123def456)\n```\nfertig.')
    expect(hideInternalIds('Thread-ID: thr_abc123def456')).toBe('Thread-ID: thr_abc123def456')
    expect(hideInternalIds('Kurz (thr_abc) und (Notiz)')).toBe('Kurz (thr_abc) und (Notiz)')
  })
})
