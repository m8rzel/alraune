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

  app.log.info(`Speicher: ${store.kind === 'postgres' ? 'Postgres' : `SQLite (${config.sqlitePath})`}, Mail: ${config.mailMode}, gehostet: ${config.hosted}`)
  if (config.pepperIsRandom) app.log.warn('AUTH_PEPPER fehlt – zufälliger Wert für diesen Start; offene Anmeldecodes verfallen beim Neustart')
  if (!config.hosted && config.mailMode === 'smtp' && config.allowedEmails.length === 0 && config.quotaBytes === 0)
    app.log.warn('Offene Anmeldung ohne Speichergrenze: jede E-Mail-Adresse kann ein Konto anlegen und den Speicher füllen – ist der Server öffentlich erreichbar, ALLOWED_EMAILS oder QUOTA_BYTES setzen')
  if (config.mailMode === 'log') app.log.warn('MAIL_MODE=log – Anmeldecodes stehen im Server-Log. Nur für Entwicklung oder Einzelbetrieb.')
  if (config.mailMode === 'off' && config.mailModeDefaulted)
    app.log.warn(
      'MAIL_MODE nicht gesetzt – in Produktion (NODE_ENV=production) bzw. gehostet ist der Mailversand deshalb AUS und niemand kann sich anmelden. ' +
        'Setze MAIL_MODE=smtp mit SMTP_URL (oder bewusst MAIL_MODE=log für den Einzelbetrieb).',
    )
  app.log.info(`Dateispeicher: ${describeBlobConfig(config.blob)}`)
  if (config.oidc) {
    app.log.info(`Anmeldung über OIDC: ${config.oidc.issuer} (Rücksprung ${config.oidc.redirectUri})`)
    if (config.oidc.allowedDomains.length === 0 && config.allowedEmails.length === 0)
      app.log.warn('OIDC ohne OIDC_ALLOWED_DOMAINS: jede vom Anbieter bestätigte Adresse darf ein Konto anlegen')
    if (config.oidc.trustUnverifiedEmail) app.log.warn('OIDC_TRUST_UNVERIFIED_EMAIL=true – nur bei einem Anbieter, der E-Mail-Adressen selbst verwaltet')
  }
  if (config.allowedEmails.length > 0) app.log.info(`Anmeldung nur für ${config.allowedEmails.length} Einträge aus ALLOWED_EMAILS`)
  if (config.minAppVersion) app.log.info(`Älteste angenommene App-Version: ${config.minAppVersion}`)
  if (config.trustProxy !== false) app.log.info(`TRUST_PROXY: ${Array.isArray(config.trustProxy) ? config.trustProxy.join(', ') : `${config.trustProxy} Stufe(n)`}`)

  const stop = async (sig: string): Promise<void> => {
    app?.log.info(`${sig} empfangen – fahre herunter`)
    await app?.close()
    process.exit(0)
  }
  process.once('SIGTERM', () => void stop('SIGTERM'))
  process.once('SIGINT', () => void stop('SIGINT'))

  await app.listen({ host: config.host, port: config.port })
}

main().catch((e: Error) => {
  console.error('Start fehlgeschlagen:', e.message)
  process.exit(1)
})
