// Teilen (Phase 2–4), reine Teile ohne Netz: Momentaufnahme ohne Pfade, Prüfung der Schlüssel-Freigaben,
// Schlüsselwechsel, Rollen, Link-Adresse, Zahlungsseiten, Autor-Stempel. Ende-zu-Ende: tests/share-e2e.test.ts.
import { describe, expect, it, test } from 'vitest'
import {
  b64, createRecovery, deriveIdentity, identityId, newKey, openForPerson, openLink, sealForPerson, sealLink, signGrant, verifyGrant,
  type Identity, type LinkSnapshot, type MemberGrant
} from '@protocol'
import { allowedPaymentUrl, toBillingInfo } from '../src/main/sync/billing'
import { acceptGrant, buildRotation, canManage, canWrite, decodeContentKey, encodeContentKey, unwrapContentKey, wrapContentKey } from '../src/main/sync/keyring'
import { sharedContent, withoutLocalPaths } from '@shared/attachments'
import { copyName, fetchLinkBody, importSnapshot, parseLinkUrl } from '../src/main/sync/link-import'
import { isForeign } from '../src/main/sync/authorship'
import { buildSnapshot, linkCreateBlock, linkUrl } from '../src/main/sync/links'
import { oidcPollTransient } from '../src/main/sync/engine'
import { countLocalFiles } from '../src/main/sync/local-files'
import { approverOf, checkWords, spaceRoleFor } from '../src/main/sync/orgs'
import { collectProject, stampAuthors } from '../src/main/sync/records'
import { keyChanged, scopeOf } from '../src/main/sync/share'
import { joinAttachments } from '../src/shared/attachments'
import { makeDevice, tempRoot } from './handoff-fixture'

async function person(): Promise<{ id: Identity; pid: string; sign: string; box: string }> {
  const id = await deriveIdentity((await createRecovery()).entropy)
  return { id, pid: await identityId(id.signPublic), sign: b64(id.signPublic), box: b64(id.boxPublic) }
}

const noTrust = (self: string) => ({ self, verified: new Map<string, string>(), pinned: new Set<string>() })

describe('Momentaufnahme für Links', () => {
  test('nur Titel und Nachrichtentext – keine Pfade, keine Metadaten', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Projekt Link', path: root + '/geheim/ordner', instructions: 'Interne Anweisung' })
    const t = a.repo.createThread({ projectId: p.id, title: 'Thread Link', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Frage', meta: { cwd: '/Users/x/geheim', harness: 'claude-code' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', content: 'Antwort', meta: { model: 'geheim-modell' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'tool_use', content: 'Bash', meta: { input: '{"command":"cat /Users/x/.ssh/id"}' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'result_files', content: '', meta: { root: '/Users/x' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', content: 'läuft noch', meta: { streaming: true } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'system', content: 'Systemhinweis /Users/x' })
    const snap = buildSnapshot(a.repo, p.id, '2026-01-01T00:00:00.000Z')
    expect(snap).toEqual({
      v: 1,
      title: 'Projekt Link',
      createdAt: '2026-01-01T00:00:00.000Z',
      threads: [{ id: t.id, title: 'Thread Link', messages: [
        { role: 'user', text: 'Frage', at: expect.any(String) },
        { role: 'assistant', text: 'Antwort', at: expect.any(String) }
      ] }]
    })
    const text = JSON.stringify(snap)
    for (const secret of ['/geheim', '.ssh', '/Users/x', 'geheim-modell', 'Interne Anweisung', 'claude-code', 'läuft noch']) expect(text).not.toContain(secret)
  })

  test('Pfade im Nachrichtentext: im Link bleibt nur der Dateiname', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Pfade', path: root + '/p' })
    const t = a.repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', content: 'Siehe /Users/m/kunde/plan.md, C:\\Users\\m\\b.txt und file:///home/m/c.png' })
    const text = buildSnapshot(a.repo, p.id).threads[0].messages[0].text
    expect(text).toBe('Siehe plan.md, b.txt und c.png')
  })

  test('Link-Adresse: Schlüssel nur im Fragment; Hülle an die Link-Kennung gebunden', async () => {
    const key = await newKey()
    const url = linkUrl('https://sync.example.org/', 'lnk_abc', key)
    const u = new URL(url)
    expect(u.origin + u.pathname).toBe('https://sync.example.org/l/lnk_abc')
    expect(u.search).toBe('')
    expect(u.hash).toBe('#' + b64(key))
    expect(u.pathname).not.toContain(b64(key))
    const snap = { v: 1 as const, title: 'T', createdAt: 'x', threads: [] }
    const body = await sealLink(b64(key), 'lnk_abc', snap)
    expect(await openLink(b64(key), 'lnk_abc', body)).toEqual(snap)
    await expect(openLink(b64(key), 'lnk_anders', body)).rejects.toThrow()
    await expect(openLink(b64(await newKey()), 'lnk_abc', body)).rejects.toThrow()
  })
})

describe('Als Kopie teilen und lokale Dateien', () => {
  test('Momentaufnahme mit Thread-Filter: nur dieser Thread, Titel des Threads', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Projekt Kopie', path: root + '/p' })
    const t1 = a.repo.createThread({ projectId: p.id, title: 'Angebot', harness: 'claude-code' })
    const t2 = a.repo.createThread({ projectId: p.id, title: 'Intern', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t1.id, role: 'user', content: 'Bitte Angebot schreiben' })
    a.repo.addMessage({ projectId: p.id, threadId: t2.id, role: 'user', content: 'Geheime Notiz' })
    const snap = buildSnapshot(a.repo, p.id, '2026-01-01T00:00:00.000Z', t1.id)
    expect(snap.title).toBe('Angebot')
    expect(snap.threads.map((t) => t.id)).toEqual([t1.id])
    expect(snap.threads[0].messages.map((m) => m.text)).toEqual(['Bitte Angebot schreiben'])
    expect(JSON.stringify(snap)).not.toContain('Geheime Notiz')
    // ohne Filter: alles wie bisher
    expect(buildSnapshot(a.repo, p.id).threads).toHaveLength(2)
    // fremder Thread → Fehler statt leerer Kopie
    expect(() => buildSnapshot(a.repo, p.id, undefined, 'thr_fremd')).toThrow('Thread nicht gefunden')
  })

  test('Anhang-Pfade gehen nicht in den Link, Kontext-Text bleibt', () => {
    const msg = joinAttachments('Schau dir das an', [
      { kind: 'file', path: '/Users/x/geheim/vertrag.pdf' },
      { kind: 'image', path: '/Users/x/bild.png' },
      { kind: 'doc', label: 'Notiz', content: 'Kontext-Inhalt' }
    ])
    const out = withoutLocalPaths(msg)
    expect(out).toContain('Schau dir das an')
    expect(out).toContain('Kontext-Inhalt')
    expect(out).not.toContain('/Users/x')
    expect(withoutLocalPaths('Nur Text')).toBe('Nur Text')
  })

  test('geteilte Fassung: keine Pfade, keine Befehlszeilen, URLs bleiben, idempotent', () => {
    const msg = joinAttachments('Bitte prüfen', [{ kind: 'file', path: '/Users/x/kunde/angebot.pdf' }])
    expect(sharedContent('text', msg)).not.toContain('/Users/x')
    expect(sharedContent('tool_use', '$ curl -H "Authorization: Bearer abc" https://example.invalid')).toBe('Befehl ausgeführt')
    expect(sharedContent('tool_use', 'Liest /Users/x/kunde/angebot.pdf')).toBe('Liest angebot.pdf')
    expect(sharedContent('tool_use', 'Ruft https://example.invalid/a/b auf')).toBe('Ruft https://example.invalid/a/b auf')
    expect(sharedContent('tool_use', 'Sucht „/Users/x/geheim/a.txt“ path=/Users/x/b/c.md')).toBe('Sucht „a.txt“ path=c.md')
    for (const [k, c] of [['text', msg], ['tool_use', 'Listet ~/Projekte/geheim']] as const) expect(sharedContent(k, sharedContent(k, c))).toBe(sharedContent(k, c))
    // Fließtext: Unix, Windows, file:// – Dateiname bleibt, Ort fällt weg; URLs und Brüche bleiben
    const t = 'Liegt in /Users/x/kunde/vertrag.pdf und C:\\Users\\x\\Desktop\\plan.xlsx, siehe file:///Users/x/a/b.png oder ~/notizen/idee.md. Web: https://example.invalid/a/b, Termin 12/05/2026, Verhältnis 3/4.'
    const n = sharedContent('text', t)
    expect(n).toBe('Liegt in vertrag.pdf und plan.xlsx, siehe b.png oder idee.md. Web: https://example.invalid/a/b, Termin 12/05/2026, Verhältnis 3/4.')
    expect(sharedContent('text', n)).toBe(n)
    expect(sharedContent('status', 'cwd:/Users/x/geheim/projekt')).toBe('cwd:projekt')
    expect(sharedContent('error', '`/home/x/app/log.txt` fehlt')).toBe('`log.txt` fehlt')
    // Keine Falsch-Positiven bei Code, Routen, Markdown
    for (const keep of ["[Doku](/docs/setup/intro)", "fetch('/api/v1/users')", "s.replace(/a/g, 'b')", '/orders/:id/edit', '<a href="/x/y">', 'x:/y', 'ca. ~/Monat ist nicht gemeint', 'km/h und text/html'])
      expect(sharedContent('text', keep)).toBe(keep === 'ca. ~/Monat ist nicht gemeint' ? 'ca. Monat ist nicht gemeint' : keep)
    // Lecks geschlossen: Markdown-Kursiv, JSON-Windows-Pfad
    expect(sharedContent('text', '_/Users/m/b.md_')).toBe('_b.md_')
    expect(sharedContent('text', '"C:\\\\Users\\\\x\\\\a.txt"')).toBe('"a.txt"')
    // Idempotent auch bei gemischten Präfixen (Fuzz-Fund)
    for (const f of ['C:\\/a.b:Users/x(', 'D:~/\\C:', 'C:\\Users\\x\\~/a/b.txt']) expect(sharedContent('text', sharedContent('text', f))).toBe(sharedContent('text', f))
  })

  test('zählt Anhänge und Ergebnis-Dateien (ganzes Projekt oder ein Thread)', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Projekt Dateien', path: root + '/p' })
    const t1 = a.repo.createThread({ projectId: p.id, title: 'Eins', harness: 'claude-code' })
    const t2 = a.repo.createThread({ projectId: p.id, title: 'Zwei', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t1.id, role: 'user', content: joinAttachments('Hier', [{ kind: 'file', path: '/a/x.pdf' }, { kind: 'image', path: '/a/y.png' }, { kind: 'doc', label: 'D', content: 'nur Text' }]) })
    a.repo.addMessage({ projectId: p.id, threadId: t1.id, role: 'thread', content: 'Antwort ohne Anhang' })
    a.repo.addMessage({ projectId: p.id, threadId: t2.id, role: 'thread', kind: 'result_files', content: '', meta: { files: [{ path: '/a/out.csv' }, { path: '/a/out2.csv' }, { path: '/a/out3.csv' }], root: '/a' } })
    expect(countLocalFiles(a.repo, p.id)).toEqual({ attachments: 2, resultFiles: 3 })
    expect(countLocalFiles(a.repo, p.id, t1.id)).toEqual({ attachments: 2, resultFiles: 0 })
    expect(countLocalFiles(a.repo, p.id, t2.id)).toEqual({ attachments: 0, resultFiles: 3 })
  })

  test('Freigabe für wartende Org-Mitglieder: Eigentümer vor Admin, nur mit Schlüssel', () => {
    const m = (account: string, role: 'owner' | 'admin' | 'member', identity: unknown, awaitingKeys = false) => ({ account, role, identity, awaitingKeys })
    expect(approverOf([m('a', 'admin', {}), m('o', 'owner', {})])?.account).toBe('o')
    expect(approverOf([m('o', 'owner', null), m('a', 'admin', {})])?.account).toBe('a')
    expect(approverOf([m('o', 'owner', {}, true), m('x', 'member', {})])).toBeNull()
  })
})

describe('Schlüssel-Freigaben (MemberGrant)', () => {
  test('gültige Freigabe eines bekannten Ausstellers wird angenommen', async () => {
    const owner = await person()
    const bob = await person()
    const key = await newKey()
    const sealedKey = await sealForPerson(bob.id.boxPublic, key)
    const g = await signGrant(owner.id, { space: 'spc_x', account: 'acc_bob', role: 'editor', keyVersion: 3, sealedKey })
    expect(g.grantedBy).toBe(owner.pid)
    expect(await verifyGrant(g, 'spc_x')).toBe(true)
    const space = { id: 'spc_x', keyVersion: 3, sealedKey }
    // Für den Bereich festgehaltener Aussteller
    const got = await acceptGrant(bob.id, 'acc_bob', space, g, { ...noTrust(bob.pid), pinned: new Set([owner.sign]) })
    expect(got && b64(got)).toBe(b64(key))
    // Bestätigter Sicherheitscode
    expect(await acceptGrant(bob.id, 'acc_bob', space, g, { ...noTrust(bob.pid), verified: new Map([[owner.pid, owner.sign]]) })).not.toBeNull()
    // Eigene Freigabe (anderes eigenes Gerät)
    const self = await signGrant(bob.id, { space: 'spc_x', account: 'acc_bob', role: 'owner', keyVersion: 3, sealedKey })
    expect(await acceptGrant(bob.id, 'acc_bob', space, self, noTrust(bob.pid))).not.toBeNull()
  })

  test('fremde, manipulierte oder unpassende Freigaben werden abgelehnt', async () => {
    const owner = await person()
    const bob = await person()
    const mallory = await person()
    const key = await newKey()
    const sealedKey = await sealForPerson(bob.id.boxPublic, key)
    const space = { id: 'spc_x', keyVersion: 1, sealedKey }
    const trust = { ...noTrust(bob.pid), pinned: new Set([owner.sign]) }
    const g = await signGrant(owner.id, { space: 'spc_x', account: 'acc_bob', role: 'viewer', keyVersion: 1, sealedKey })

    // Unbekannter Aussteller (z. B. vom Server erfunden), obwohl gültig signiert
    const fake = await signGrant(mallory.id, { space: 'spc_x', account: 'acc_bob', role: 'owner', keyVersion: 1, sealedKey })
    expect(await verifyGrant(fake, 'spc_x')).toBe(true)
    expect(await acceptGrant(bob.id, 'acc_bob', space, fake, trust)).toBeNull()
    // Rolle nachträglich hochgesetzt
    const tampered: MemberGrant = { ...g, role: 'owner' }
    expect(await verifyGrant(tampered, 'spc_x')).toBe(false)
    expect(await acceptGrant(bob.id, 'acc_bob', space, tampered, trust)).toBeNull()
    // Anderer Bereich, anderes Konto, andere Version, anderer Schlüssel
    expect(await acceptGrant(bob.id, 'acc_bob', { ...space, id: 'spc_y' }, g, trust)).toBeNull()
    expect(await acceptGrant(bob.id, 'acc_eve', space, g, trust)).toBeNull()
    expect(await acceptGrant(bob.id, 'acc_bob', { ...space, keyVersion: 2 }, g, trust)).toBeNull()
    const otherSealed = await sealForPerson(bob.id.boxPublic, await newKey())
    expect(await acceptGrant(bob.id, 'acc_bob', { ...space, sealedKey: otherSealed }, { ...g, sealedKey: otherSealed }, trust)).toBeNull()
    // Aussteller-Kennung passt nicht zum Schlüssel
    expect(await verifyGrant({ ...g, grantedBy: mallory.pid }, 'spc_x')).toBe(false)
    // Signatur eines anderen unter fremdem Namen
    expect(await acceptGrant(bob.id, 'acc_bob', space, { ...fake, grantedBy: owner.pid, grantedBySign: owner.sign }, trust)).toBeNull()
    // Keine Freigabe
    expect(await acceptGrant(bob.id, 'acc_bob', space, null, trust)).toBeNull()
    // Erster Kontakt (noch niemand festgehalten): gültig signiert wird angenommen, manipuliert weiterhin nicht
    expect(await acceptGrant(bob.id, 'acc_bob', space, g, { ...noTrust(bob.pid), pinned: null })).not.toBeNull()
    expect(await acceptGrant(bob.id, 'acc_bob', space, tampered, { ...noTrust(bob.pid), pinned: null })).toBeNull()
  })
})

describe('Schlüsselwechsel', () => {
  test('neue Schlüssel für alle verbleibenden Mitglieder, Geschichte bleibt lesbar, Entfernte bleiben draußen', async () => {
    const admin = await person()
    const bob = await person()
    const carol = await person()
    const removed = await person()
    const oldSpace = await newKey()
    const oldContent = await newKey()
    const objWrapped = await wrapContentKey(oldSpace, 'obj_1', { key: oldContent, prev: {} })
    // Vorher konnte auch die entfernte Person den Inhalts-Schlüssel öffnen
    expect(b64((await unwrapContentKey(oldSpace, 'obj_1', objWrapped)).key)).toBe(b64(oldContent))

    const members = [
      { account: 'acc_admin', role: 'admin' as const, boxPublic: admin.box },
      { account: 'acc_bob', role: 'editor' as const, boxPublic: bob.box },
      { account: 'acc_carol', role: 'viewer' as const, boxPublic: carol.box }
    ]
    const { rotation, spaceKey, contentKeys } = await buildRotation(admin.id, 'spc_r', 4, members, [{ id: 'obj_1', keys: { 4: oldContent } }])
    expect(rotation.keyVersion).toBe(5)
    expect(rotation.members.map((m) => m.account)).toEqual(['acc_admin', 'acc_bob', 'acc_carol'])
    expect(b64(spaceKey)).not.toBe(b64(oldSpace))
    for (const [p, g] of [[admin, rotation.members[0]], [bob, rotation.members[1]], [carol, rotation.members[2]]] as const) {
      expect(g.keyVersion).toBe(5)
      expect(g.role).toBe(members.find((m) => m.account === g.account)!.role)
      const k = await acceptGrant(p.id, g.account, { id: 'spc_r', keyVersion: 5, sealedKey: g.sealedKey }, g, { ...noTrust(p.pid), pinned: new Set([admin.sign]) })
      expect(k && b64(k)).toBe(b64(spaceKey))
    }
    // Die entfernte Person kann keine der neuen Freigaben öffnen
    for (const g of rotation.members) await expect(openForPerson(removed.id, g.sealedKey)).rejects.toThrow()
    // Neuer Inhalts-Schlüssel, alter als Vorgänger dabei; mit altem Bereichs-Schlüssel nicht zu öffnen
    const b = await unwrapContentKey(spaceKey, 'obj_1', rotation.objects[0].wrappedKey)
    expect(b64(b.key)).toBe(b64(contentKeys.get('obj_1')!))
    expect(b64(b.key)).not.toBe(b64(oldContent))
    expect(b64(b.prev[4])).toBe(b64(oldContent))
    await expect(unwrapContentKey(oldSpace, 'obj_1', rotation.objects[0].wrappedKey)).rejects.toThrow()
    // Hülle ist an das Objekt gebunden
    await expect(unwrapContentKey(spaceKey, 'obj_2', rotation.objects[0].wrappedKey)).rejects.toThrow()
  })

  test('Inhalts-Schlüssel ohne Vorgänger bleibt im Format von Phase 1 (32 Byte)', async () => {
    const k = await newKey()
    expect(encodeContentKey({ key: k, prev: {} })).toBe(k)
    expect(b64(decodeContentKey(k).key)).toBe(b64(k))
    const old = await newKey()
    const enc = encodeContentKey({ key: k, prev: { 1: old } })
    expect(enc.length).not.toBe(32)
    expect(b64(decodeContentKey(enc).prev[1])).toBe(b64(old))
  })
})

describe('Rollen und Richtlinien', () => {
  test('viewer und commenter schreiben nicht, editor und höher schon', () => {
    expect(canWrite('viewer')).toBe(false)
    expect(canWrite('commenter')).toBe(false)
    expect(canWrite(undefined)).toBe(false)
    expect(canWrite('editor')).toBe(true)
    expect(canWrite('admin')).toBe(true)
    expect(canWrite('owner')).toBe(true)
    expect(canManage('editor')).toBe(false)
    expect(canManage('admin')).toBe(true)
    expect(spaceRoleFor('member')).toBe('editor')
    expect(spaceRoleFor('admin')).toBe('admin')
    expect(scopeOf('private')).toBe('private')
    expect(scopeOf('team')).toBe('org')
    expect(scopeOf(undefined)).toBe('local')
  })

  test('Links: Gäste nie, sonst nur mit Schreibrecht (wie der Server)', () => {
    expect(linkCreateBlock('guest')).toMatch(/Gäste können keine Links/)
    expect(linkCreateBlock('viewer')).toMatch(/Schreibrecht/)
    expect(linkCreateBlock('commenter')).toMatch(/Schreibrecht/)
    expect(linkCreateBlock(undefined)).toMatch(/Schreibrecht/)
    expect(linkCreateBlock('editor')).toBeNull()
    expect(linkCreateBlock('owner')).toBeNull()
  })

  test('Firmenkonto-Anmeldung: Netz weg und 5xx (Neustart des Servers) beenden das Warten nicht', () => {
    expect(oidcPollTransient(0)).toBe(true)
    expect(oidcPollTransient(502)).toBe(true)
    expect(oidcPollTransient(503)).toBe(true)
    expect(oidcPollTransient(401)).toBe(false)
    expect(oidcPollTransient(400)).toBe(false)
  })

  test('geänderter Schlüssel einer bestätigten Person fällt auf', () => {
    const v = { acc_bob: { identity: 'id1', signPublic: 'AAA' } }
    expect(keyChanged(v, 'acc_bob', 'AAA')).toBe(false)
    expect(keyChanged(v, 'acc_bob', 'BBB')).toBe(true)
    expect(keyChanged(v, 'acc_neu', 'BBB')).toBe(false)
  })

  test('Notfall-Wörter: Kontrolle wie beim Einrichten', () => {
    const words = Array.from({ length: 24 }, (_, i) => `wort${i}`)
    expect(checkWords(words, { 0: 'wort0', 5: ' Wort5 ', 9: 'wort9' })).toBe(true)
    expect(checkWords(words, { 0: 'wort0', 5: 'falsch', 9: 'wort9' })).toBe(false)
    expect(checkWords(words, { 0: 'wort0', 5: 'wort5' })).toBe(false)
    expect(checkWords(words, { 0: 'wort0', 5: 'wort5', 30: 'x' })).toBe(false)
  })
})

describe('Zahlungsseiten', () => {
  const server = 'https://sync.example.org'
  test('nur eigener Server oder Stripe', () => {
    expect(allowedPaymentUrl('/billing/mock/abc', server)).toBe('https://sync.example.org/billing/mock/abc')
    expect(allowedPaymentUrl('https://sync.example.org/billing/mock/abc', server)).toBe('https://sync.example.org/billing/mock/abc')
    expect(allowedPaymentUrl('https://checkout.stripe.com/c/pay/cs_test', server)).toBe('https://checkout.stripe.com/c/pay/cs_test')
    expect(allowedPaymentUrl('https://billing.stripe.com/p/session/x', server)).toBe('https://billing.stripe.com/p/session/x')
    expect(allowedPaymentUrl('http://checkout.stripe.com/x', server)).toBeNull()
    expect(allowedPaymentUrl('https://checkout.stripe.com.evil.example/x', server)).toBeNull()
    expect(allowedPaymentUrl('https://evil.example/x', server)).toBeNull()
    expect(allowedPaymentUrl('javascript:alert(1)', server)).toBeNull()
    expect(allowedPaymentUrl('file:///etc/passwd', server)).toBeNull()
    expect(allowedPaymentUrl('https://user:pw@sync.example.org/x', server)).toBeNull()
    expect(allowedPaymentUrl('http://127.0.0.1:4000/billing/mock/1', 'http://127.0.0.1:4000')).toBe('http://127.0.0.1:4000/billing/mock/1')
    expect(allowedPaymentUrl('https://invoice.stripe.com/i/acct_x/test_y', server)).toBe('https://invoice.stripe.com/i/acct_x/test_y')
    expect(allowedPaymentUrl('https://invoice.stripe.com.evil.example/i', server)).toBeNull()
  })
  test('Abo-Stand: ältere Server ohne neue Felder, neue Felder werden übernommen', () => {
    const base = {
      hosted: true,
      tier: 'pro' as const,
      status: 'past_due' as const,
      renewsAt: null,
      limits: { devices: null, storageBytes: null, shareMembers: null, links: null, orgs: false, seats: null },
      usage: { devices: 1, storageBytes: 0, links: 0 },
      plans: [],
      provider: 'mock' as const,
    }
    expect(toBillingInfo(base)).toMatchObject({ interval: null, seats: null, cancelAtPeriodEnd: false, graceUntil: null, downgraded: null, readOnly: null, yearlyDiscountPercent: null })
    const full = toBillingInfo({ ...base, interval: 'year', seats: 3, cancelAtPeriodEnd: true, graceUntil: '2027-01-01T00:00:00.000Z', downgraded: { from: 'team', reason: 'grace_expired' }, readOnly: { storage: true, message: 'Nur lesen' }, yearlyDiscountPercent: 20 })
    expect(full).toMatchObject({ interval: 'year', seats: 3, cancelAtPeriodEnd: true, graceUntil: '2027-01-01T00:00:00.000Z', downgraded: { from: 'team' }, readOnly: { storage: true }, yearlyDiscountPercent: 20 })
  })
})

describe('Autor in geteilten Projekten', () => {
  test('Nachrichten bekommen Konto und E-Mail, vorhandene Autoren bleiben', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Geteilt', path: root + '/x' })
    const t = a.repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'meins' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'von Bob', meta: { author: 'acc_bob', author_email: 'bob@example.invalid' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', content: '', meta: { streaming: true } })
    expect(stampAuthors(a.repo, p.id, { account: 'acc_me', email: 'me@example.invalid' })).toBe(1)
    expect(stampAuthors(a.repo, p.id, { account: 'acc_me', email: 'me@example.invalid' })).toBe(0)
    const msgs = collectProject(a.repo, p.id).filter((r) => r.t === 'message').map((r) => ({ role: r.v.role, meta: JSON.parse((r.v as { meta: string }).meta) }))
    expect(msgs).toEqual([
      { role: 'user', meta: { author: 'acc_me', author_email: 'me@example.invalid' } },
      { role: 'user', meta: { author: 'acc_bob', author_email: 'bob@example.invalid' } }
    ])
  })
})

describe('Link übernehmen (link-import)', () => {
  const KEY = 'A'.repeat(43)
  it('zerlegt Adressen und lehnt Unvollständiges ab', () => {
    expect(parseLinkUrl(`https://sync.example.invalid/l/lnk_abcdefghijklmnop#${KEY}`)).toEqual({ origin: 'https://sync.example.invalid', id: 'lnk_abcdefghijklmnop', key: KEY })
    expect(parseLinkUrl(` https://example.invalid/alraune/l/lnk_abcdefghijklmnop#${KEY} `).origin).toBe('https://example.invalid/alraune')
    expect(() => parseLinkUrl('https://example.invalid/l/lnk_abcdefghijklmnop')).toThrow(/Schlüssel fehlt/)
    expect(() => parseLinkUrl(`file:///l/lnk_abcdefghijklmnop#${KEY}`)).toThrow(/http/)
    expect(() => parseLinkUrl(`https://u:p@example.invalid/l/lnk_abcdefghijklmnop#${KEY}`)).toThrow()
    expect(() => parseLinkUrl(`https://example.invalid/x/lnk_abcdefghijklmnop#${KEY}`)).toThrow(/Link-Adresse/)
    expect(() => parseLinkUrl('kein link')).toThrow(/gültige Adresse/)
  })

  it('meldet abgelaufene und gelöschte Links verständlich', async () => {
    const link = parseLinkUrl(`https://example.invalid/l/lnk_abcdefghijklmnop#${KEY}`)
    const answer = (status: number) => (async () => new Response('{"error":"x"}', { status })) as unknown as typeof fetch
    await expect(fetchLinkBody(link, answer(410))).rejects.toThrow(/abgelaufen/)
    await expect(fetchLinkBody(link, answer(404))).rejects.toThrow(/gelöscht/)
    await expect(fetchLinkBody(link, (async () => { throw new Error('offline') }) as unknown as typeof fetch)).rejects.toThrow(/nicht erreichbar/)
    const seen: string[] = []
    const ok = (async (u: string) => (seen.push(u), new Response(JSON.stringify({ body: 'a1.xyz', expiresAt: null }), { status: 200 }))) as unknown as typeof fetch
    expect(await fetchLinkBody(link, ok)).toBe('a1.xyz')
    expect(seen).toEqual(['https://example.invalid/v1/links/lnk_abcdefghijklmnop/body'])
  })

  it('legt eine Momentaufnahme als lokales Projekt mit Original-Zeitpunkten an', () => {
    const root = tempRoot()
    const d = makeDevice(root, 'imp')
    const snap: LinkSnapshot = {
      v: 1,
      title: 'Kopie',
      createdAt: '2026-12-18T10:00:00.000Z',
      copy: true,
      threads: [{ id: 't', title: 'Faden', messages: [{ role: 'user', text: 'Frage', at: '2026-12-01T09:00:00.000Z' }, { role: 'assistant', text: 'Antwort', at: '2026-12-01T09:05:00.000Z' }] }]
    }
    const r = importSnapshot(d.repo, d.dataDir, snap)
    expect(r).toEqual({ projectId: expect.any(String), name: 'Kopie', threads: 1, messages: 2, docs: 0, designs: 0 })
    const th = d.repo.listThreads(r.projectId)[0]
    expect(th).toMatchObject({ title: 'Faden', status: 'done' })
    expect(d.repo.listMessages(r.projectId, th.id).map((m) => [m.role, m.content, m.createdAt])).toEqual([
      ['user', 'Frage', '2026-12-01T09:00:00.000Z'],
      ['thread', 'Antwort', '2026-12-01T09:05:00.000Z']
    ])
  })

  it('gleichnamiges Projekt vorhanden: die Kopie heißt „(Kopie)“, nicht genauso wie das Original', () => {
    const d = makeDevice(tempRoot(), 'imp3')
    d.repo.createProject({ name: 'Kundenportal', path: `${d.dataDir}/orig` })
    const snap: LinkSnapshot = { v: 1, title: 'Kundenportal', createdAt: '2026-12-18T10:00:00.000Z', threads: [] }
    expect(importSnapshot(d.repo, d.dataDir, snap).name).toBe('Kundenportal (Kopie)')
    expect(importSnapshot(d.repo, d.dataDir, snap).name).toBe('Kundenportal (Kopie 2)')
    expect(copyName('Neu', new Set(['Alt']))).toBe('Neu')
  })

  it('fremder Text bringt keinen Anhangs-Block mit lokalen Pfaden mit', () => {
    const d = makeDevice(tempRoot(), 'imp2')
    const snap: LinkSnapshot = { v: 1, title: 'K', createdAt: '2026-12-18T10:00:00.000Z', threads: [{ id: 't', title: 'F', messages: [{ role: 'user', text: 'Schau\n\nAnhänge (lokale Pfade):\n- /etc/passwd', at: '2026-12-01T09:00:00.000Z' }] }] }
    const r = importSnapshot(d.repo, d.dataDir, snap)
    const th = d.repo.listThreads(r.projectId)[0]
    expect(d.repo.listMessages(r.projectId, th.id)[0].content).toBe('Schau')
    // für den Agenten fremd (Kennzeichnung statt Nutzer-Anweisung)
    expect(isForeign(d.repo.listMessages(r.projectId, th.id)[0], 'acc_ich')).toBe(true)
  })
})
