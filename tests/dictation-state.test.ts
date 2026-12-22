// State machine of dictation in the input field: interim text, stop, Escape, sending during recording, level.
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

describe('Dictation state', () => {
  it('empty field: interim results grow along, stop + final result takes over', () => {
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

  it('existing text stays, dictation lands at the cursor position with spaces', () => {
    let s = begin('Bitte prüfen. Danke', 13)
    s = onPartial(s, 'den Login')
    expect(display(s)).toEqual({ before: 'Bitte prüfen. ', interim: 'den Login', after: ' Danke' })
    const r = commit(s, 'Den Login auch')
    expect(r.text).toBe('Bitte prüfen. Den Login auch Danke')
    expect(r.text.slice(0, r.caret)).toBe('Bitte prüfen. Den Login auch')
  })

  it('no space before punctuation after it', () => {
    expect(joinDictated('Hallo', 'Welt', '!').text).toBe('Hallo Welt!')
    expect(joinDictated('Hallo ', 'Welt', ' heute').text).toBe('Hallo Welt heute')
  })

  it('Escape discards only the dictated part', () => {
    let s = begin('Vorher ', 7)
    s = onPartial(s, 'das soll weg')
    const r = cancel(s)
    expect(r.text).toBe('Vorher ')
    expect(r.caret).toBe(7)
    expect(r.state).toEqual(IDLE)
  })

  it('sending during recording takes the current interim result', () => {
    let s = begin('Kurz:', 5)
    s = onPartial(s, 'alles grün')
    expect(commit(s).text).toBe('Kurz: alles grün')
  })

  it('end without result leaves the text unchanged', () => {
    const s = requestStop(begin('Text', 4))
    expect(commit(s, '').text).toBe('Text')
  })

  it('level: limited to 0…1, newest at the end, at most MAX_LEVELS values', () => {
    let l: number[] = []
    l = pushLevel(l, 1.7)
    l = pushLevel(l, -0.2)
    l = pushLevel(l, Number.NaN)
    expect(l).toEqual([1, 0, 0])
    for (let i = 0; i < MAX_LEVELS + 20; i++) l = pushLevel(l, i / 1000)
    expect(l).toHaveLength(MAX_LEVELS)
    expect(l.at(-1)).toBeCloseTo((MAX_LEVELS + 19) / 1000)
  })

  it('without a running session events change nothing', () => {
    expect(onPartial(IDLE, 'x')).toBe(IDLE)
    expect(requestStop(IDLE)).toBe(IDLE)
  })
})
