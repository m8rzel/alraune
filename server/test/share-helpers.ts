// Bausteine für die Teilen- und Organisations-Tests: Personen mit echter Identität, Bereiche mit echtem Schlüssel,
// signierte Freigaben wie in der App.
import { randomBytes } from 'node:crypto'
import {
  b64,
  deriveIdentity,
  newKey,
  publicIdentity,
  sealForPerson,
  signGrant,
  unb64,
  type Identity,
  type MemberGrant,
  type PublicIdentity,
  type SpaceRole,
} from '@alraune/protocol'
import type { Response as LightMyRequestResponse } from 'light-my-request'
import { expect } from 'vitest'
import { bearer, login, type Harness, type Session } from './helpers'

export const rid = (n = 16): string => randomBytes(n).toString('base64url')

export interface Person {
  s: Session
  id: Identity
  pub: PublicIdentity
}

export type Req = (s: Session | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => Promise<LightMyRequestResponse>

export const requester =
  (h: () => Harness): Req =>
  (s, method, url, payload) =>
    h().app.inject({ method, url, payload, headers: s ? bearer(s) : {} })

/** angemeldet und mit hinterlegter Identität */
export async function person(h: Harness, email: string): Promise<Person> {
  const s = await login(h, email)
  const id = await deriveIdentity(randomBytes(32))
  const pub = await publicIdentity(id)
  const r = await h.app.inject({ method: 'PUT', url: '/v1/me/identity', payload: pub, headers: bearer(s) })
  expect(r.statusCode).toBe(200)
  return { s, id, pub }
}

/** Freigabe von `by` an ein Konto (mit dessen öffentlicher Identität) */
export async function grantFor(
  by: Identity,
  space: string,
  to: { account: string; boxPublic: string },
  role: SpaceRole,
  keyVersion: number,
  key: Uint8Array,
): Promise<MemberGrant> {
  const sealedKey = await sealForPerson(unb64(to.boxPublic), key)
  return signGrant(by, { space, account: to.account, role, keyVersion, sealedKey })
}

export const target = (p: Person): { account: string; boxPublic: string } => ({ account: p.s.accountId, boxPublic: p.pub.boxPublic })

/** geteilter Bereich mit einem Objekt; Schlüssel und Objekt-ID zurück */
export async function sharedSpace(req: Req, owner: Person): Promise<{ space: string; object: string; key: Uint8Array }> {
  const space = rid()
  const object = rid()
  const key = await newKey()
  const sealedKey = await sealForPerson(unb64(owner.pub.boxPublic), key)
  expect((await req(owner.s, 'POST', '/v1/spaces', { id: space, kind: 'shared', sealedKey, meta: 'a1.name' })).statusCode).toBe(201)
  expect((await req(owner.s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.wrapped-v1', meta: 'a1.meta' })).statusCode).toBe(201)
  return { space, object, key }
}

export const fakeKey = (): string => b64(randomBytes(32))
