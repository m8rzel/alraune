// Diktat: Ausgabe des Swift-Helfers lesen und den Prozess steuern (gegen ein Ersatz-Skript statt des echten Helfers).
import { describe, expect, it } from 'vitest'
import type { DictationEvent } from '@shared/api/dictation'
import { DictationController, type HelperCommand } from '../src/main/dictation/controller'
import { LineSplitter, dictationErrorText, parseHelperLine } from '../src/main/dictation/protocol'

describe('parseHelperLine', () => {
  it('liest ready, partial, final', () => {
    expect(parseHelperLine('{"type":"ready","locale":"de-DE","onDevice":true}')).toEqual({ kind: 'ready' })
    expect(parseHelperLine('{"type":"partial","text":"Hallo"}')).toEqual({ kind: 'partial', text: 'Hallo' })
    expect(parseHelperLine('  {"type":"final","text":"Hallo Welt."}\r')).toEqual({ kind: 'final', text: 'Hallo Welt.' })
  })
  it('übersetzt Fehlercodes in deutsche Hinweise', () => {
    const e = parseHelperLine('{"type":"error","code":"mic_denied","message":"x"}')
    expect(e).toMatchObject({ kind: 'error', code: 'mic_denied' })
    expect(e && e.kind === 'error' && e.message).toContain('Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon → Alraune erlauben')
    expect(dictationErrorText('speech_denied')).toContain('Spracherkennung')
    expect(dictationErrorText('recognition_failed', 'Fehler X')).toBe('Fehler X')
  })
  it('ignoriert Müll, Unbekanntes und Probe-Zeilen', () => {
    expect(parseHelperLine('')).toBeNull()
    expect(parseHelperLine('2026-01-01 Logzeile')).toBeNull()
    expect(parseHelperLine('{"type":')).toBeNull()
    expect(parseHelperLine('{"type":"probe","mic":"authorized"}')).toBeNull()
    expect(parseHelperLine('[1,2]')).toBeNull()
  })
  it('setzt Zeilen über Stückgrenzen zusammen', () => {
    const s = new LineSplitter()
    expect(s.push('{"type":"par')).toEqual([])
    expect(s.push('tial","text":"a"}\n{"type":"final"')).toEqual(['{"type":"partial","text":"a"}'])
    expect(s.push(',"text":"b"}')).toEqual([])
    expect(s.flush()).toEqual(['{"type":"final","text":"b"}'])
  })
})

/** Ersatz-Helfer in Node: verhält sich wie der Swift-Helfer (ready, partial, bei stdin-EOF/SIGTERM final). */
const FAKE = String.raw`
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const mode = process.argv[1]
if (mode === 'denied') { out({ type: 'error', code: 'mic_denied', message: 'verweigert' }); process.exit(2) }
if (mode === 'abort') { process.kill(process.pid, 'SIGABRT') }
if (mode === 'pause') {
  // wie die macOS-Erkennung: nach der Pause beginnt das Teilergebnis neu, dann endet die Aufgabe und eine neue beginnt
  let last = { text: '', task: 0 }
  const seq = [
    { type: 'partial', text: 'Erst', task: 0 }, { type: 'partial', text: 'Erst der Anfang.', task: 0 },
    { type: 'partial', text: 'Nach', task: 0 }, { type: 'partial', text: 'Nach der Pause', task: 0 },
    { type: 'segment', text: 'Nach der Pause geht es weiter.', task: 0 },
    { type: 'partial', text: 'Und noch', task: 1 }
  ]
  out({ type: 'ready' })
  seq.forEach((o, i) => setTimeout(() => { last = o; out(o) }, 20 + i * 15))
  const finish = () => { out({ type: 'final', text: 'Und noch mehr', task: 1 }); process.exit(0) }
  process.stdin.on('end', finish)
  process.stdin.resume()
  process.on('SIGTERM', finish)
}
else if (mode === 'deaf') { process.on('SIGTERM', () => {}); out({ type: 'ready' }); process.stdin.resume(); setInterval(() => {}, 1000) }
else {
  let text = ''
  let done = false
  const finish = () => { if (done) return; done = true; out({ type: 'final', text }); process.exit(0) }
  out({ type: 'ready' })
  // halbe Zeile, um das Zusammensetzen zu prüfen
  process.stdout.write('{"type":"partial",')
  setTimeout(() => { text = 'Hallo Welt'; process.stdout.write('"text":"Hallo"}\n'); out({ type: 'partial', text }) }, 30)
  process.stdin.on('end', finish)
  process.stdin.resume()
  process.on('SIGTERM', finish)
}
`

function fake(mode = 'normal'): HelperCommand {
  return { cmd: process.execPath, args: ['-e', FAKE, mode], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

function setup(mode?: string, stopGraceMs?: number, maxDurationMs?: number) {
  const events: { id: string; e: DictationEvent }[] = []
  let endResolve!: () => void
  let ended = new Promise<void>((r) => (endResolve = r))
  const c = new DictationController({
    command: () => (mode === 'missing' ? null : fake(mode)),
    onEvent: (id, e) => {
      events.push({ id, e })
      if (e.kind === 'end') {
        endResolve()
        ended = new Promise<void>((r) => (endResolve = r))
      }
    },
    stopGraceMs,
    maxDurationMs
  })
  const waitFor = async (kind: DictationEvent['kind']) => {
    for (let i = 0; i < 200; i++) {
      if (events.some((x) => x.e.kind === kind)) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`kein ${kind}`)
  }
  return { c, events, waitFor, ended: () => ended }
}

describe('DictationController', () => {
  it('Pause und neue Erkennungsaufgabe: der Text wächst nur, nichts verschwindet', async () => {
    const { c, events, waitFor } = setup('pause')
    const id = c.start()
    await waitFor('ready')
    for (let i = 0; i < 100 && !events.some((x) => x.e.kind === 'partial' && x.e.text.endsWith('Und noch')); i++) await new Promise((r) => setTimeout(r, 20))
    await c.stop(id)
    const texts = events.map((x) => x.e).filter((e) => e.kind === 'partial' || e.kind === 'final').map((e) => ('text' in e ? e.text : ''))
    expect(texts).toEqual([
      'Erst',
      'Erst der Anfang.',
      'Erst der Anfang. Nach',
      'Erst der Anfang. Nach der Pause',
      'Erst der Anfang. Nach der Pause geht es weiter.',
      'Erst der Anfang. Nach der Pause geht es weiter. Und noch',
      'Erst der Anfang. Nach der Pause geht es weiter. Und noch mehr'
    ])
  })


  it('partial → stop → final → end, mit Sitzungs-ID', async () => {
    const { c, events, waitFor } = setup()
    const id = c.start()
    expect(c.running).toBe(true)
    await waitFor('ready')
    for (let i = 0; i < 100 && !events.some((x) => x.e.kind === 'partial' && x.e.text === 'Hallo Welt'); i++) await new Promise((r) => setTimeout(r, 20))
    await c.stop(id)
    expect(c.running).toBe(false)
    expect(events.every((x) => x.id === id)).toBe(true)
    expect(events.map((x) => x.e)).toEqual([
      { kind: 'ready' },
      { kind: 'partial', text: 'Hallo' },
      { kind: 'partial', text: 'Hallo Welt' },
      { kind: 'final', text: 'Hallo Welt' },
      { kind: 'end' }
    ])
  })

  it('höchstens ein Prozess: neuer Start beendet den alten', async () => {
    const { c, events, waitFor, ended } = setup()
    const a = c.start()
    await waitFor('ready')
    const firstEnd = ended()
    const b = c.start()
    expect(b).not.toBe(a)
    await firstEnd
    expect(c.sessionId).toBe(b)
    // die alte Sitzung meldet nur noch ihr Ende, kein final
    expect(events.filter((x) => x.id === a).map((x) => x.e.kind)).toEqual(['ready', 'end'])
    await c.stop(b)
    // Stopp mit fremder ID tut nichts
    await c.stop('gibt-es-nicht')
  })

  it('Fehler vom Helfer kommt mit deutschem Hinweis, danach end', async () => {
    const { c, events, ended } = setup('denied')
    c.start()
    await ended()
    expect(events.map((x) => x.e.kind)).toEqual(['error', 'end'])
    const err = events[0].e
    expect(err.kind === 'error' && err.message).toMatch(/Mikrofon → Alraune erlauben/)
  })

  it('Absturz ohne Ausgabe wird als Fehler gemeldet', async () => {
    const { c, events, ended } = setup('abort')
    c.start()
    await ended()
    expect(events.map((x) => x.e.kind)).toEqual(['error', 'end'])
    const err = events[0].e
    expect(err.kind === 'error' && err.code).toBe('crashed')
    expect(err.kind === 'error' && err.message).toMatch(/SIGABRT|134/)
  })

  it('reagiert der Helfer nicht, wird er nach der Frist beendet', async () => {
    const { c, events, waitFor } = setup('deaf', 150)
    const id = c.start()
    await waitFor('ready')
    await c.stop(id)
    expect(c.running).toBe(false)
    // gewollter Stopp: kein Absturz-Fehler, sondern leeres Ergebnis
    expect(events.map((x) => x.e)).toEqual([{ kind: 'ready' }, { kind: 'final', text: '' }, { kind: 'end' }])
  })

  it('Höchstdauer: Aufnahme endet von selbst mit Endergebnis', async () => {
    const { c, events, waitFor } = setup(undefined, undefined, 300)
    c.start()
    await waitFor('end')
    expect(c.running).toBe(false)
    expect(events.some((x) => x.e.kind === 'final')).toBe(true)
  })

  it('ohne Helfer: verständlicher Fehler beim Start', () => {
    const { c } = setup('missing')
    expect(() => c.start()).toThrow(/Diktat-Helfer fehlt/)
  })
})
