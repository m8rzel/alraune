// Einstieg: Konfiguration laden, Speicher öffnen, Server starten.
import type { FastifyInstance } from 'fastify'
import { buildApp } from './app'
import { describeBlobConfig } from './blob'
import { loadConfig } from './config'
import { DEV_MAIL } from './log'
import { createMailer } from './mailer'
import { openStore } from './store/sql-store'

async function main(): Promise<void> {
  const config = loadConfig()
  const store = await openStore(config)
  let app: FastifyInstance | null = null
  // MAIL_MODE=log schreibt Codes bewusst ins Log (Kennzeichen DEV_MAIL: sonst entfernt die Bereinigung die Adresse)
  const mailer = createMailer(config, { info: (m) => app?.log.info({ [DEV_MAIL]: true }, m) })
  app = await buildApp({ config, store, mailer, logger: { level: process.env.LOG_LEVEL || 'info' } })
  app.addHook('onClose', async () => store.close())

  app.log.info(`Storage: ${store.kind === 'postgres' ? 'Postgres' : `SQLite (${config.sqlitePath})`}, mail: ${config.mailMode}, hosted: ${config.hosted}`)
  if (config.pepperIsRandom) app.log.warn('AUTH_PEPPER is not set – using a random value for this run; pending sign-in codes expire on restart')
  if (!config.hosted && config.mailMode === 'smtp' && config.allowedEmails.length === 0 && config.quotaBytes === 0)
    app.log.warn('Open sign-up without a storage limit: any email address can create an account and fill the storage – if the server is publicly reachable, set ALLOWED_EMAILS or QUOTA_BYTES')
  if (config.mailMode === 'log') app.log.warn('MAIL_MODE=log – sign-in codes are written to the server log. Only for development or single-user setups.')
  if (config.mailMode === 'off' && config.mailModeDefaulted)
    app.log.warn(
      'MAIL_MODE is not set – in production (NODE_ENV=production) or when hosted, sending mail is therefore OFF and nobody can sign in. ' +
        'Set MAIL_MODE=smtp with SMTP_URL (or deliberately MAIL_MODE=log for a single-user setup).',
    )
  app.log.info(`File storage: ${describeBlobConfig(config.blob)}`)
  if (config.oidc) {
    app.log.info(`Sign-in via OIDC: ${config.oidc.issuer} (redirect ${config.oidc.redirectUri})`)
    if (config.oidc.allowedDomains.length === 0 && config.allowedEmails.length === 0)
      app.log.warn('OIDC without OIDC_ALLOWED_DOMAINS: any address verified by the provider may create an account')
    if (config.oidc.trustUnverifiedEmail) app.log.warn('OIDC_TRUST_UNVERIFIED_EMAIL=true – only with a provider that manages email addresses itself')
  }
  if (config.allowedEmails.length > 0) app.log.info(`Sign-in restricted to ${config.allowedEmails.length} entries from ALLOWED_EMAILS`)
  if (config.minAppVersion) app.log.info(`Oldest accepted app version: ${config.minAppVersion}`)
  if (config.trustProxy !== false) app.log.info(`TRUST_PROXY: ${Array.isArray(config.trustProxy) ? config.trustProxy.join(', ') : `${config.trustProxy} hop(s)`}`)

  const stop = async (sig: string): Promise<void> => {
    app?.log.info(`${sig} received – shutting down`)
    await app?.close()
    process.exit(0)
  }
  process.once('SIGTERM', () => void stop('SIGTERM'))
  process.once('SIGINT', () => void stop('SIGINT'))

  await app.listen({ host: config.host, port: config.port })
}

main().catch((e: Error) => {
  console.error('Startup failed:', e.message)
  process.exit(1)
})
