// Versand der Anmeldecodes. „log“ schreibt den Code ins Server-Log (nur Entwicklung/Selbsthosten ohne Mail),
// „smtp“ verschickt per SMTP (z. B. an einen lokalen Mail-Fänger wie Mailpit), „off“ lehnt ab.
import nodemailer from 'nodemailer'
import type { Config } from './config'

export interface Mailer {
  sendLoginCode(email: string, code: string): Promise<void>
}

export interface LogSink {
  info(msg: string): void
}

export function createMailer(config: Config, log: LogSink): Mailer {
  if (config.mailMode === 'log') {
    return {
      async sendLoginCode(email, code) {
        log.info(`Anmeldecode für ${email}: ${code}`)
      },
    }
  }
  if (config.mailMode === 'smtp' && config.smtpUrl) {
    const transport = nodemailer.createTransport(config.smtpUrl)
    return {
      async sendLoginCode(email, code) {
        await transport.sendMail({
          from: config.mailFrom,
          to: email,
          subject: `Dein Anmeldecode für ${config.name}`,
          text: `Dein Anmeldecode: ${code}\n\nEr gilt 15 Minuten. Wenn du dich nicht anmelden wolltest, ignoriere diese Nachricht.\n`,
        })
      },
    }
  }
  return {
    async sendLoginCode() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
  }
}
