import { describe, expect, it } from 'vitest'
import { DictationTranscript, isRestart, joinSegments } from '../src/main/dictation/transcript'

describe('isRestart', () => {
  it('erkennt Neubeginn nach Pause', () => {
    expect(isRestart('Ich möchte heute das Formular bauen', 'Und')).toBe(true)
    expect(isRestart('Erst der Anfang.', 'Nach der')).toBe(true)
    expect(isRestart('Ich baue das Login-Formular.', 'Ich')).toBe(true)
    expect(isRestart('Eins zwei drei.', 'Vier fünf sechs sieben.')).toBe(true)
  })
  it('Korrekturen und Fortsetzungen sind kein Neubeginn', () => {
    expect(isRestart('Ich möchte', 'Ich möchte heute')).toBe(false)
    expect(isRestart('Ich möchte heute das', 'Ich möchte')).toBe(false)
    expect(isRestart('Erst das', 'Ernst das Haus')).toBe(false)
    expect(isRestart('', 'Hallo')).toBe(false)
    expect(isRestart('Er', 'Hier ist')).toBe(false)
    expect(isRestart('Hallo', '')).toBe(false)
  })
})

describe('joinSegments', () => {
  it('Leerzeichen, großer Anfang nach Satzende, sonst unverändert', () => {
    expect(joinSegments('Erst das.', 'dann das')).toBe('Erst das. Dann das')
    expect(joinSegments('Erst das', 'das Haus')).toBe('Erst das das Haus')
    expect(joinSegments('', 'Hallo')).toBe('Hallo')
    expect(joinSegments('Hallo ', '  ')).toBe('Hallo')
  })
})

describe('DictationTranscript', () => {
  it('Teilergebnis, lange Pause, Neubeginn bei null', () => {
    const t = new DictationTranscript()
    t.partial(0, 'Ich baue')
    t.partial(0, 'Ich baue das Login-Formular.')
    expect(t.partial(0, 'Danach')).toBe('Ich baue das Login-Formular. Danach')
    expect(t.partial(0, 'Danach die Tests')).toBe('Ich baue das Login-Formular. Danach die Tests')
  })
  it('Neubeginn mit demselben ersten Wort verliert nichts', () => {
    const t = new DictationTranscript()
    t.partial(0, 'Ich baue das Login-Formular.')
    expect(t.partial(0, 'Ich')).toBe('Ich baue das Login-Formular. Ich')
    expect(t.partial(0, 'Ich teste es danach')).toBe('Ich baue das Login-Formular. Ich teste es danach')
  })
  it('Aufgabenende mitten im Satz: neue Aufgabe hängt an', () => {
    const t = new DictationTranscript()
    t.partial(0, 'Wir brauchen noch')
    expect(t.segment(0, 'Wir brauchen noch')).toBe('Wir brauchen noch')
    expect(t.partial(1, 'einen Knopf')).toBe('Wir brauchen noch einen Knopf')
  })
  it('Zeitgrenze ohne segment: neue Aufgabe übernimmt den letzten Stand der alten', () => {
    const t = new DictationTranscript()
    t.partial(0, 'Eine Minute lang reden')
    expect(t.partial(1, 'und weiter')).toBe('Eine Minute lang reden und weiter')
  })
  it('zwei Pausen hintereinander, leere Zwischenstände löschen nichts', () => {
    const t = new DictationTranscript()
    t.partial(0, 'Eins.')
    t.segment(0, 'Eins.')
    t.partial(1, 'Zwei.')
    t.partial(1, '')
    t.segment(1, 'Zwei.')
    t.partial(2, '')
    expect(t.partial(2, 'drei.')).toBe('Eins. Zwei. Drei.')
    expect(t.segment(2, '')).toBe('Eins. Zwei. Drei.')
    expect(t.partial(3, 'Vier')).toBe('Eins. Zwei. Drei. Vier')
  })
})
