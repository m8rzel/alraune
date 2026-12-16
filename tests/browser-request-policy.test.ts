import { describe, expect, it } from 'vitest'
import { decideRequest } from '../src/main/browser/request-policy'

const local = (u: string) => u.startsWith('http://localhost')
const deny = { webContentsId: 1, isRequestAllowed: local }
const free = { webContentsId: 2, isRequestAllowed: () => true }
const ext = 'https://example.org/x'

describe('Browser: Anfrage → Fenster → Regel', () => {
  it('mit Zuordnung gilt nur die Regel des eigenen Fensters', () => {
    expect(decideRequest([deny, free], 1, ext, () => true)).toBe(false)
    expect(decideRequest([deny, free], 1, 'http://localhost:5173/a.js', () => false)).toBe(true)
    expect(decideRequest([deny, free], 2, ext, () => false)).toBe(true)
    // Fenster ohne Regel: frei
    expect(decideRequest([{ webContentsId: 3 }], 3, ext, () => false)).toBe(true)
  })

  it('ohne Zuordnung: strengste Regel aller offenen Fenster und über alle Projekte', () => {
    expect(decideRequest([deny, free], undefined, ext, () => true)).toBe(false)
    expect(decideRequest([free], undefined, ext, () => true)).toBe(true)
    expect(decideRequest([free], 99, ext, () => false)).toBe(false) // unbekanntes Fenster
    // kein Fenster offen: nicht mehr „alles frei“, sondern Projektregel
    expect(decideRequest([], undefined, ext, () => false)).toBe(false)
    expect(decideRequest([], undefined, ext, () => true)).toBe(true)
  })

  it('Rückfall je Sitzung: ein „ablehnen“-Projekt in der Offline-Sitzung bremst Service Worker der normalen Sitzung nicht', () => {
    // window.ts übergibt nur die Fenster DERSELBEN Sitzung; normale Sitzung: Rückfall frei
    const normalSession = [free]
    expect(decideRequest(normalSession, undefined, 'https://example.org/sw.js', () => true)).toBe(true)
    // Übergang: Fenster eines „ablehnen“-Projekts noch in der normalen Sitzung → dort nur lokal
    expect(decideRequest([free, deny], undefined, 'https://example.org/sw.js', () => true)).toBe(false)
    expect(decideRequest([free, deny], undefined, 'http://localhost:5173/sw.js', () => true)).toBe(true)
    // keine Fenster in der normalen Sitzung: frei
    expect(decideRequest([], undefined, 'https://example.org/sw.js', () => true)).toBe(true)
  })

  it('Fehler in einer Regel → sperren', () => {
    const boom = { webContentsId: 1, isRequestAllowed: () => { throw new Error('x') } }
    expect(decideRequest([boom], 1, ext, () => true)).toBe(false)
    expect(decideRequest([], undefined, ext, () => { throw new Error('x') })).toBe(false)
  })
})
