// Zustandsautomat des Diktats im Eingabefeld: vorläufiger Text, Stopp, Escape, Senden während der Aufnahme, Pegel.
import { describe, expect, it } from 'vitest'
import {
  IDLE,
  MAX_LEVELS,
  begin,
  cancel,
  commit,
  display,
  isActive,
  joinDictated,
  onPartial,
  onReady,
  pushLevel,
  requestStop
} from '../src/renderer/src/lib/dictation'

describe('Diktat-Zustand', () => {
  it('leeres Feld: Zwischenstände wachsen mit, Stopp + Endergebnis übernimmt', () => {
    let s = begin('', 0)
    expect(s.phase).toBe('starting')
    s = onReady(s)
    expect(s.phase).toBe('recording')
    s = onPartial(s, 'Hallo')
    s = onPartial(s, 'Hallo Konrad')
    expect(display(s)).toEqual({ before: '', interim: 'Hallo Konrad', after: '' })
    s = requestStop(s)
    expect(s.phase).toBe('stopping')
    const r = commit(s, 'Hallo Konrad.')
    expect(r.text).toBe('Hallo Konrad.')
    expect(r.caret).toBe(13)
    expect(isActive(r.state)).toBe(false)
  })

  it('vorhandener Text bleibt stehen, Diktat landet an der Cursor-Stelle mit Leerzeichen', () => {
    let s = begin('Bitte prüfen. Danke', 13)
    s = onPartial(s, 'den Login')
    expect(display(s)).toEqual({ before: 'Bitte prüfen. ', interim: 'den Login', after: ' Danke' })
    const r = commit(s, 'Den Login auch')
    expect(r.text).toBe('Bitte prüfen. Den Login auch Danke')
    expect(r.text.slice(0, r.caret)).toBe('Bitte prüfen. Den Login auch')
  })

  it('kein Leerzeichen vor Satzzeichen dahinter', () => {
    expect(joinDictated('Hallo', 'Welt', '!').text).toBe('Hallo Welt!')
    expect(joinDictated('Hallo ', 'Welt', ' heute').text).toBe('Hallo Welt heute')
  })

  it('Escape verwirft nur den diktierten Teil', () => {
    let s = begin('Vorher ', 7)
    s = onPartial(s, 'das soll weg')
    const r = cancel(s)
    expect(r.text).toBe('Vorher ')
    expect(r.caret).toBe(7)
    expect(r.state).toEqual(IDLE)
  })

  it('Senden während der Aufnahme nimmt den aktuellen Zwischenstand', () => {
    let s = begin('Kurz:', 5)
    s = onPartial(s, 'alles grün')
    expect(commit(s).text).toBe('Kurz: alles grün')
  })

  it('Ende ohne Ergebnis lässt den Text unverändert', () => {
    const s = requestStop(begin('Text', 4))
    expect(commit(s, '').text).toBe('Text')
  })

  it('Pegel: begrenzt auf 0…1, neueste am Ende, höchstens MAX_LEVELS Werte', () => {
    let l: number[] = []
    l = pushLevel(l, 1.7)
    l = pushLevel(l, -0.2)
    l = pushLevel(l, Number.NaN)
    expect(l).toEqual([1, 0, 0])
    for (let i = 0; i < MAX_LEVELS + 20; i++) l = pushLevel(l, i / 1000)
    expect(l).toHaveLength(MAX_LEVELS)
    expect(l.at(-1)).toBeCloseTo((MAX_LEVELS + 19) / 1000)
  })

  it('ohne laufende Sitzung ändern Ereignisse nichts', () => {
    expect(onPartial(IDLE, 'x')).toBe(IDLE)
    expect(requestStop(IDLE)).toBe(IDLE)
  })
})
