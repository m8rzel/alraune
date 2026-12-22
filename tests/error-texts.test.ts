// Error messages that end up in the UI: without status codes and technical codes, with a hint at what to do.
import { describe, expect, it } from 'vitest'
import { serverUnreachable, SyncClient, serverErrorText } from '../src/main/sync/client'
import { s3Unreachable, s3Backend, s3ErrorText } from '../src/main/sync/storage/s3'
import { storeConnectError } from '../src/main/sync/storage/sync'

const JARGON = /\b\d{3}\b|HTTP|SignatureDoesNotMatch|InvalidAccessKeyId|NoSuchBucket|ECONN|fetch failed|InternalError/

describe('Server errors without their own message', () => {
  it('no status code in the text, each with a next step', () => {
    for (const status of [400, 401, 403, 404, 409, 413, 429, 500, 502, 503]) {
      const t = serverErrorText(status)
      expect(t, String(status)).not.toMatch(JARGON)
      expect(t.length).toBeGreaterThan(10)
    }
    expect(serverErrorText(401)).toMatch(/neu anmelden/)
    expect(serverErrorText(503)).toMatch(/später/)
  })
  it('unreachable server: plain text with hint instead of technical cause', async () => {
    const c = new SyncClient('http://127.0.0.1:1', null, null, 2000)
    await expect(c.info()).rejects.toThrow(serverUnreachable())
    expect(serverUnreachable()).toMatch(/prüfen/)
  })
  it('response without JSON (proxy in front) becomes plain text', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('<html>Bad Gateway</html>', { status: 502 })) as typeof fetch
    try {
      const err = await new SyncClient('http://127.0.0.1:9', null, null, 2000).req('GET', '/v1/me').catch((e: Error) => e)
      expect((err as Error).message).not.toMatch(JARGON)
      expect((err as Error).message).toMatch(/später/)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe('S3 errors', () => {
  const target = { endpoint: 'http://127.0.0.1:9', region: 'us-east-1', bucket: 'b', prefix: '', pathStyle: true, accessKeyId: 'AKTEST' }
  const xml = (code: string): string => `<?xml version="1.0"?><Error><Code>${code}</Code><Message>x</Message></Error>`

  it('wrong key: no "SignatureDoesNotMatch", but what to check', async () => {
    const fake = (async () => new Response(xml('SignatureDoesNotMatch'), { status: 403 })) as typeof fetch
    const b = s3Backend(target, 'geheim', { fetch: fake })
    const err = await b.list('').catch((e: Error) => e)
    expect((err as Error).message).not.toMatch(JARGON)
    expect((err as Error).message).toMatch(/Zugangsdaten beim Anbieter/)
  })
  it('unreachable: without the technical cause', async () => {
    const fake = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const err = await s3Backend(target, 'geheim', { fetch: fake }).list('').catch((e: Error) => e)
    expect((err as Error).message).not.toMatch(JARGON)
    expect((err as Error).message).toMatch(/prüfen/)
  })
  it('with the words of the form (Zugangs-Kennung, Adresse) instead of jargon', () => {
    // in the form the fields are called "Adresse" and "Zugangs-Kennung" – not "Endpunkt" or "Schlüssel-ID"
    for (const [status, code] of [[403, 'SignatureDoesNotMatch'], [403, 'InvalidAccessKeyId'], [404, ''], [403, '']] as const) {
      const t = s3ErrorText('Lesen', status, code)
      expect(t, `${status} ${code}`).not.toMatch(/Endpunkt|Schlüssel-ID|Access Key/)
    }
    expect(s3ErrorText('Lesen', 403, 'SignatureDoesNotMatch')).toMatch(/Zugangs-Kennung/)
    expect(s3Unreachable()).not.toMatch(/Endpunkt/)
    expect(s3Unreachable()).toMatch(/Adresse/)
  })
  it('connect: storage message without contradictory preamble, never raw file system texts', () => {
    // before: "In diesen Speicher kann … nicht schreiben: Speicher nicht erreichbar …"
    expect(storeConnectError('s3', new Error(s3Unreachable()))).toBe(s3Unreachable())
    expect(storeConnectError('s3', new Error(s3Unreachable()))).not.toMatch(/nicht schreiben/)
    const eacces = Object.assign(new Error("EACCES: permission denied, open '/Users/test/x'"), { code: 'EACCES' })
    const t = storeConnectError('folder', eacces)
    expect(t).not.toMatch(/EACCES|permission|\/Users/)
    expect(t).toMatch(/Schreibrechte/)
    expect(storeConnectError('folder', Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }))).toMatch(/kein Platz/)
    expect(storeConnectError('s3', new Error('not readable'))).toMatch(/Leserechte/)
  })
  it('all cases without codes', () => {
    for (const [status, code] of [[403, ''], [404, 'NoSuchBucket'], [404, ''], [500, 'InternalError'], [400, 'InvalidArgument'], [403, 'RequestTimeTooSkewed']] as const)
      expect(s3ErrorText('Lesen', status, code), `${status} ${code}`).not.toMatch(JARGON)
  })
})
