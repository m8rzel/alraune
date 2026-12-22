// Test scaffold: app with test mailer and adjustable clock over SQLite (always) or Postgres (ALRAUNE_TEST_PG).
import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { buildApp, type AppDeps } from '../src/app'
import { loadConfig, type Config } from '../src/config'
import type { Mailer } from '../src/mailer'
import { openStore } from '../src/store/sql-store'
import type { Store } from '../src/store/types'

export const PG_URL = process.env.ALRAUNE_TEST_PG || ''

export class TestMailer implements Mailer {
  readonly codes = new Map<string, string>()
  readonly invites: { email: string; invitedBy: string }[] = []
  readonly magicLinks = new Map<string, string>()
  async sendLoginCode(email: string, code: string): Promise<void> {
    this.codes.set(email, code)
  }
  async sendInvite(email: string, invitedBy: string): Promise<void> {
    this.invites.push({ email, invitedBy })
  }
  async sendMagicLink(email: string, url: string): Promise<void> {
    this.magicLinks.set(email, url)
  }
  /** Mails around deletion, in order */
  readonly deletion: { email: string; kind: 'scheduled' | 'canceled' | 'deleted'; deleteAt?: string; url?: string | null }[] = []
  async sendDeletionScheduled(email: string, deleteAt: string, url: string | null): Promise<void> {
    this.deletion.push({ email, kind: 'scheduled', deleteAt, url })
  }
  async sendDeletionCanceled(email: string): Promise<void> {
    this.deletion.push({ email, kind: 'canceled' })
  }
  async sendAccountDeleted(email: string): Promise<void> {
    this.deletion.push({ email, kind: 'deleted' })
  }
}

export interface Harness {
  app: FastifyInstance
  store: Store
  mailer: TestMailer
  clock: { t: number }
  config: Config
  close(): Promise<void>
}

/** own schema per harness so that Postgres runs do not interfere with each other */
export async function pgSchemaUrl(): Promise<{ url: string; drop: () => Promise<void> }> {
  const schema = `t_${randomBytes(6).toString('hex')}`
  const c = new pg.Client({ connectionString: PG_URL })
  await c.connect()
  await c.query(`CREATE SCHEMA ${schema}`)
  await c.end()
  const u = new URL(PG_URL)
  u.searchParams.set('options', `-c search_path=${schema}`)
  return {
    url: u.toString(),
    drop: async () => {
      const d = new pg.Client({ connectionString: PG_URL })
      await d.connect()
      await d.query(`DROP SCHEMA ${schema} CASCADE`)
      await d.end()
    },
  }
}

export async function harness(kind: 'sqlite' | 'postgres', env: Record<string, string> = {}, extra: Partial<AppDeps> = {}): Promise<Harness> {
  const config = loadConfig({ RATE_LIMITS: 'false', MAIL_MODE: 'off', AUTH_PEPPER: 'test-pepper', ...env })
  let drop = async (): Promise<void> => {}
  if (kind === 'postgres') {
    const s = await pgSchemaUrl()
    config.databaseUrl = s.url
    drop = s.drop
  } else {
    config.databaseUrl = null
    config.sqlitePath = ':memory:'
  }
  const store = await openStore(config)
  const mailer = new TestMailer()
  const clock = { t: Date.parse('2026-12-18T10:00:00Z') }
  const app = await buildApp({ config, store, mailer, now: () => clock.t, ...extra })
  return {
    app,
    store,
    mailer,
    clock,
    config,
    async close() {
      await app.close()
      await store.close()
      await drop()
    },
  }
}

export interface Session {
  token: string
  accountId: string
  email: string
}

/** Sign-in via email code like the app */
export async function login(h: Harness, email: string): Promise<Session> {
  const r1 = await h.app.inject({ method: 'POST', url: '/v1/auth/email', payload: { email } })
  if (r1.statusCode !== 200) throw new Error(`auth/email ${r1.statusCode} ${r1.body}`)
  const code = h.mailer.codes.get(email.toLowerCase())!
  const r2 = await h.app.inject({ method: 'POST', url: '/v1/auth/verify', payload: { pending: r1.json().pending, code } })
  if (r2.statusCode !== 200) throw new Error(`auth/verify ${r2.statusCode} ${r2.body}`)
  return { token: r2.json().token, accountId: r2.json().account.id, email }
}

export const bearer = (s: Session, extra: Record<string, string> = {}): Record<string, string> => ({ authorization: `Bearer ${s.token}`, ...extra })
