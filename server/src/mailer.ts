// Versand der Anmeldecodes und Einladungen. „log“ schreibt den Code ins Server-Log (nur Entwicklung/Selbsthosten ohne Mail),
// „smtp“ verschickt per SMTP (z. B. an einen lokalen Mail-Fänger wie Mailpit), „off“ lehnt ab.
import nodemailer from 'nodemailer'
import type { Config } from './config'

export interface Mailer {
  sendLoginCode(email: string, code: string): Promise<void>
  /** Einladung in eine Organisation; der Name der Organisation ist verschlossen und steht deshalb nicht in der Mail */
  sendInvite(email: string, invitedBy: string): Promise<void>
}

const inviteText = (server: string, invitedBy: string): string =>
  `${invitedBy || 'Jemand'} hat dich in eine Organisation auf ${server} eingeladen.\n\n` +
  `Öffne Alraune, melde dich mit dieser Adresse an und nimm die Einladung unter Einstellungen → Organisation an. ` +
  `Sie gilt 7 Tage. Wenn du niemanden dieses Namens kennst, ignoriere diese Nachricht.\n`

export interface LogSink {
  info(msg: string): void
}

export function createMailer(config: Config, log: LogSink): Mailer {
  if (config.mailMode === 'log') {
    return {
      async sendLoginCode(email, code) {
        log.info(`Anmeldecode für ${email}: ${code}`)
      },
      async sendInvite(email, invitedBy) {
        log.info(`Einladung für ${email} von ${invitedBy || 'unbekannt'}`)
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
      async sendInvite(email, invitedBy) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Einladung zu ${config.name}`, text: inviteText(config.name, invitedBy) })
      },
    }
  }
  return {
    async sendLoginCode() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
    async sendInvite() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
  }
}
