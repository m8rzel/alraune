import { describe, expect, it } from 'vitest'
import { mergeActivity, MAX_STEPS_PER_CARD } from '../src/main/browser/activity'
import { parseTarget, SiteAccess, siteChoiceFromAnswer, siteOf, type GrantStore } from '../src/main/browser/origins'
import { buildElementScript, buildSnapshotScript, formatSnapshot, sanitizeRawSnapshot } from '../src/main/browser/snapshot'

describe('Adressen und Website-Schlüssel', () => {
  it('normalisiert und bildet den Schlüssel', () => {
    expect(parseTarget('example.com')).toEqual({ url: 'https://example.com/', site: 'example.com' })
    expect(parseTarget('http://WWW.Example.com/a?b=1').site).toBe('example.com')
    expect(parseTarget('localhost:5173/x')).toEqual({ url: 'https://localhost:5173/x', site: 'localhost:5173' })
    expect(parseTarget('http://localhost:5173').site).toBe('localhost:5173')
    expect(siteOf('about:blank')).toBeNull()
    expect(siteOf('https://www.foo.de/x')).toBe('foo.de')
  })
  it('lehnt gefährliche Schemata und Zugangsdaten ab', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'chrome://settings', '', 'https://user:pw@example.com'])
      expect(() => parseTarget(bad)).toThrow()
  })
  it('Antworten der Karte', () => {
    expect(siteChoiceFromAnswer('o1')).toBe('once')
    expect(siteChoiceFromAnswer('o2')).toBe('always')
    expect(siteChoiceFromAnswer('o3')).toBe('deny')
    expect(siteChoiceFromAnswer('lieber nicht')).toBe('deny')
  })
})

describe('SiteAccess', () => {
  const mem = (): GrantStore & { rows: Set<string> } => {
    const rows = new Set<string>()
    return { rows, hasGrant: (p, s) => rows.has(`${p}|${s}`), addGrant: (p, s) => void rows.add(`${p}|${s}`) }
  }
  it('einmal gilt nur für das Fenster, immer gilt für das Projekt', () => {
    const store = mem()
    const a = new SiteAccess(store)
    expect(a.check('p1', 'w1', 'example.com')).toBe('ask')
    a.allowOnce('w1', 'example.com')
    expect(a.check('p1', 'w1', 'example.com')).toBe('allow')
    expect(a.check('p1', 'w2', 'example.com')).toBe('ask')
    a.endSession('w1')
    expect(a.check('p1', 'w1', 'example.com')).toBe('ask')
    a.allowAlways('p1', 'w1', 'foo.de', 'thread:t')
    expect(a.check('p1', 'w9', 'foo.de')).toBe('allow')
    expect(a.check('p2', 'w9', 'foo.de')).toBe('ask')
    a.denyForSession('w3', 'bar.de')
    expect(a.check('p1', 'w3', 'bar.de')).toBe('deny')
  })
})

describe('Seitenauszug', () => {
  it('Skripte sind gültiges JavaScript', () => {
    expect(() => new Function(`return ${buildSnapshotScript()}`)).not.toThrow()
    expect(() => new Function(`return ${buildElementScript('e1', 'click')}`)).not.toThrow()
    expect(() => new Function(`return ${buildElementScript('e1\'"); evil()', 'select', '`${x}`')}`)).not.toThrow()
  })
  it('bereitet Text und Elemente auf und verwirft Müll', () => {
    const raw = sanitizeRawSnapshot({
      url: 'https://example.com/',
      title: 'Beispiel',
      text: 'Hallo Welt',
      moreElements: 3,
      elements: [
        { ref: 'e1', role: 'link', name: 'Mehr', tag: 'a', href: 'https://example.com/mehr' },
        { ref: 'e2', role: 'textbox', name: 'Passwort', tag: 'input', type: 'password', sensitive: true },
        { ref: 'e3', role: 'button', name: 'Senden', tag: 'button', disabled: true },
        { ref: 'x; drop', role: 'button' },
        null
      ]
    })
    expect(raw.elements).toHaveLength(3)
    const out = formatSnapshot(raw)
    expect(out).toContain('Seite: Beispiel')
    expect(out).toContain('[e1] link „Mehr“ → https://example.com/mehr')
    expect(out).toContain('[e2] textbox (password) „Passwort“ (geschützt, Tippen nicht erlaubt)')
    expect(out).toContain('[e3] button „Senden“ (deaktiviert)')
    expect(out).toContain('… und 3 weitere')
  })
  it('kürzt langen Text', () => {
    const out = formatSnapshot({ url: 'u', title: 't', text: 'x'.repeat(50), elements: [], moreElements: 0 }, { maxText: 10 })
    expect(out).toContain('xxxxxxxxx…')
    expect(out).toContain('(keine gefunden)')
  })
})

describe('Aktivitäten zusammenfassen', () => {
  const now = new Date('2026-12-16T10:00:00Z')
  it('neue Karte ohne Vorgänger, Anhängen bei gleicher Sitzung', () => {
    const a = mergeActivity(null, { action: 'open', url: 'https://a.de/', title: 'A' }, 'thr_1', now)
    expect(a.mode).toBe('new')
    const b = mergeActivity({ kind: 'activity', meta: a.meta as never }, { action: 'click', url: 'https://a.de/x', title: 'X', detail: '„Los“' }, 'thr_1', new Date(now.getTime() + 1000))
    expect(b.mode).toBe('append')
    expect(b.meta.steps).toHaveLength(2)
    expect(b.meta.action).toBe('click')
    const c = mergeActivity({ kind: 'activity', meta: b.meta as never }, { action: 'screenshot', url: 'https://a.de/x', title: 'X', thumbnail: 'data:image/jpeg;base64,AA' }, 'thr_1', new Date(now.getTime() + 2000))
    expect(c.meta.thumbnail).toBe('data:image/jpeg;base64,AA')
    const d = mergeActivity({ kind: 'activity', meta: c.meta as never }, { action: 'snapshot', url: 'https://a.de/x', title: 'X' }, 'thr_1', new Date(now.getTime() + 3000))
    expect(d.meta.thumbnail).toBe('data:image/jpeg;base64,AA')
  })
  it('neue Karte bei anderer Nachricht, anderem Fenster, alter Karte oder voller Karte', () => {
    const a = mergeActivity(null, { action: 'open', url: 'u', title: 't' }, 'w', now)
    expect(mergeActivity({ kind: 'text', meta: {} }, { action: 'open', url: 'u', title: 't' }, 'w', now).mode).toBe('new')
    expect(mergeActivity({ kind: 'activity', meta: a.meta as never }, { action: 'open', url: 'u', title: 't' }, 'w2', now).mode).toBe('new')
    expect(mergeActivity({ kind: 'activity', meta: a.meta as never }, { action: 'open', url: 'u', title: 't' }, 'w', new Date(now.getTime() + 3600_000)).mode).toBe('new')
    let m = a.meta
    for (let i = 1; i < MAX_STEPS_PER_CARD; i++) m = mergeActivity({ kind: 'activity', meta: m as never }, { action: 'snapshot', url: 'u', title: 't' }, 'w', now).meta
    expect(m.steps).toHaveLength(MAX_STEPS_PER_CARD)
    expect(mergeActivity({ kind: 'activity', meta: m as never }, { action: 'snapshot', url: 'u', title: 't' }, 'w', now).mode).toBe('new')
  })
})
