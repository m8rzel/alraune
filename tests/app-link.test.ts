// App scheme alraune://link/…: only valid http(s) link addresses (…/l/<id>#<key>) get through, everything else
// is discarded. The web view (server/web/app-link.js) builds exactly the format the app understands.
import { describe, expect, it } from 'vitest'
import { OPEN_APP_LINK, appLinkFromArgv, isOpenAppLink, parseAppLink, receiveAppLink, takeIncomingLink, toAppLink } from '../src/main/app-link'
import { appLink } from '../server/web/app-link.js'

const ID = 'AbCdEfGhIjKlMnOp12'
const KEY = 'k'.repeat(40) + 'A_-'
const HTTPS = `https://links.example.invalid/l/${ID}#${KEY}`

describe('parseAppLink', () => {
  it('accepts https and http link addresses, also with port and subpath', () => {
    expect(parseAppLink(`alraune://link/https/links.example.invalid/l/${ID}#${KEY}`)).toBe(HTTPS)
    expect(parseAppLink(`alraune://link/http/127.0.0.1:8787/l/${ID}#${KEY}`)).toBe(`http://127.0.0.1:8787/l/${ID}#${KEY}`)
    expect(parseAppLink(`alraune://link/https/example.invalid/alraune/l/${ID}/#${KEY}`)).toBe(`https://example.invalid/alraune/l/${ID}#${KEY}`)
    expect(parseAppLink(`ALRAUNE://link/https/links.example.invalid/l/${ID}#${KEY}`)).toBe(HTTPS)
    expect(parseAppLink(`alraune://link/http/[::1]:8787/l/${ID}#${KEY}`)).toBe(`http://[::1]:8787/l/${ID}#${KEY}`)
  })

  it('discards everything else', () => {
    const bad: unknown[] = [
      null,
      42,
      '',
      HTTPS, // without app scheme
      `alraune://open/https/links.example.invalid/l/${ID}#${KEY}`, // different command
      `other://link/https/links.example.invalid/l/${ID}#${KEY}`,
      `alraune://link/file/links.example.invalid/l/${ID}#${KEY}`, // no http(s)
      `alraune://link/javascript/alert(1)/l/${ID}#${KEY}`,
      `alraune://link/ftp/links.example.invalid/l/${ID}#${KEY}`,
      `alraune://link/https/links.example.invalid/l/${ID}`, // key missing
      `alraune://link/https/links.example.invalid/l/${ID}#kurz`,
      `alraune://link/https/links.example.invalid/x/${ID}#${KEY}`, // no /l/
      `alraune://link/https/links.example.invalid/l/zu-kurz#${KEY}`,
      `alraune://link/https/user:pw@links.example.invalid/l/${ID}#${KEY}`, // credentials
      `alraune://link/https/evil.example.invalid@links.example.invalid/l/${ID}#${KEY}`,
      `alraune://link/https/links.example.invalid/l/${ID}?x=1#${KEY}`, // Query
      `alraune://link/https/links.example.invalid/l/${ID}#${KEY}#mehr`,
      `alraune://link/https/links example.invalid/l/${ID}#${KEY}`,
      `alraune://link/https//l/${ID}#${KEY}`, // no host
      `alraune://link/https/links.example.invalid\\@evil.example.invalid/l/${ID}#${KEY}`,
      `alraune://link/https/links.example.invalid/l/${ID}#${KEY}`.padEnd(3000, 'x')
    ]
    for (const b of bad) expect(parseAppLink(b), String(b).slice(0, 120)).toBeNull()
  })

  it('web view and app speak the same format (round trip)', () => {
    for (const href of [HTTPS, `http://127.0.0.1:8787/l/${ID}#${KEY}`, `https://example.invalid/sub/pfad/l/${ID}#${KEY}`]) {
      const u = new URL(href)
      const web = appLink({ protocol: u.protocol, host: u.host, pathname: u.pathname, hash: u.hash })
      expect(web).toBe(toAppLink(href))
      expect(parseAppLink(web)).toBe(href)
    }
  })
})

describe('Command line and pickup', () => {
  it('finds the app address in argv (Windows/Linux) and discards invalid ones', () => {
    expect(appLinkFromArgv(['/opt/Alraune/alraune', '--flag', toAppLink(HTTPS)])).toBe(HTTPS)
    expect(appLinkFromArgv(['/opt/Alraune/alraune', HTTPS])).toBeNull()
    expect(appLinkFromArgv(['/opt/Alraune/alraune', 'alraune://link/file/etc/passwd#x'])).toBeNull()
  })

  it('alraune://open only brings the app to the front (also via argv), but is not a read link', () => {
    expect(isOpenAppLink('alraune://open')).toBe(true)
    expect(isOpenAppLink('ALRAUNE://open/')).toBe(true)
    expect(isOpenAppLink('alraune://open/x')).toBe(false)
    expect(isOpenAppLink('alraune://opener')).toBe(false)
    expect(parseAppLink('alraune://open')).toBeNull()
    expect(appLinkFromArgv(['C:\\Alraune\\Alraune.exe', 'alraune://open/'])).toBe(OPEN_APP_LINK)
  })

  it('stores only valid addresses, can be picked up once, nothing is carried over', () => {
    let woke = 0
    expect(receiveAppLink('alraune://link/file/x#y', () => woke++)).toBe(false)
    expect(woke).toBe(0)
    expect(takeIncomingLink()).toBeNull()
    expect(receiveAppLink(toAppLink(HTTPS), () => woke++)).toBe(true)
    expect(woke).toBe(1)
    expect(takeIncomingLink()).toBe(HTTPS)
    expect(takeIncomingLink()).toBeNull()
  })
})
