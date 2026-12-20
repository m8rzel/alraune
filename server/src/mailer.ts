// Versand der Anmeldecodes und Einladungen. „log“ schreibt den Code ins Server-Log (nur Entwicklung/Selbsthosten ohne Mail),
// „smtp“ verschickt per SMTP (z. B. an einen lokalen Mail-Fänger wie Mailpit), „off“ lehnt ab.
import nodemailer from 'nodemailer'
import type { Config } from './config'

export interface Mailer {
  sendLoginCode(email: string, code: string): Promise<void>
  /** Einladung in eine Organisation; der Name der Organisation ist verschlossen und steht deshalb nicht in der Mail */
  sendInvite(email: string, invitedBy: string): Promise<void>
  /** Anmeldelink für die Konto-Seiten im Web (einmalig, kurz gültig); url enthält das Geheimnis hinter „#“ */
  sendMagicLink(email: string, url: string): Promise<void>
  /** Konto zum Löschen vorgemerkt: Datum (deutsch formatiert) und Adresse der Konto-Seiten zum Zurücknehmen (null ohne PUBLIC_URL) */
  sendDeletionScheduled(email: string, deleteAt: string, url: string | null): Promise<void>
  /** Vormerkung zurückgenommen */
  sendDeletionCanceled(email: string): Promise<void>
  /** Konto endgültig gelöscht */
  sendAccountDeleted(email: string): Promise<void>
}

/** Zeitpunkt für Mails und Meldungen: „1. Januar 2027, 11:00 Uhr“ (deutsche Zeit) */
export function formatDeleteAt(t: number): string {
  const d = new Date(t)
  const date = d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' })
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' })
  return `${date}, ${time} Uhr`
}

export const deletionScheduledText = (server: string, deleteAt: string, url: string | null): string =>
  `Dein Konto bei ${server} ist zum Löschen vorgemerkt. Am ${deleteAt} wird es endgültig gelöscht – ` +
  `samt allen Daten, die der Server zu deinem Konto speichert.\n\n` +
  `Bis dahin ist das Konto gesperrt: Die App gleicht nichts mehr ab, die Daten auf deinen Geräten bleiben unberührt.\n\n` +
  `So nimmst du es zurück: Melde dich auf den Konto-Seiten an${url ? ` (${url})` : ''} und klicke auf „Löschen zurücknehmen“.\n\n` +
  `Wenn du das nicht warst, nimm das Löschen zurück und melde dich bei uns.\n`
export const deletionCanceledText = (server: string): string =>
  `Das Löschen deines Kontos bei ${server} ist zurückgenommen. Dein Konto ist wieder freigegeben, die App gleicht wieder ab.\n\n` +
  `Wenn du das nicht warst, melde dich auf den Konto-Seiten an und prüfe deine Passkeys und Geräte.\n`
export const accountDeletedText = (server: string): string =>
  `Dein Konto bei ${server} ist gelöscht, ebenso alle Daten, die der Server zu deinem Konto gespeichert hat. ` +
  `Die Daten auf deinen Geräten bleiben unberührt. Sicherungen des Servers rotieren; dort verschwindet das Konto nach Ablauf ihrer Aufbewahrung.\n\n` +
  `Mit derselben Adresse kannst du jederzeit ein neues, leeres Konto anlegen.\n`

const magicText = (server: string, url: string): string =>
  `Mit diesem Link meldest du dich auf den Konto-Seiten von ${server} an:\n\n${url}\n\n` +
  `Er gilt 15 Minuten und nur ein einziges Mal. Wenn du dich nicht anmelden wolltest, ignoriere diese Nachricht.\n`

const inviteText = (server: string, invitedBy: string): string =>
  `${invitedBy || 'Jemand'} hat dich in eine Organisation auf ${server} eingeladen.\n\n` +
  `So nimmst du an:\n` +
  `1. Alraune öffnen (Download: https://alraune.work).\n` +
  `2. Einstellungen → Speicherort & Schlüssel → denselben Dienst wählen (${server}) und mit dieser Adresse anmelden.\n` +
  `3. Beim ersten Mal „Schlüssel erzeugen“: 24 Wörter sichern. Hast du schon ein Konto, reicht das Anmelden.\n` +
  `4. Einstellungen → Organisation → Einladung annehmen.\n` +
  `5. Den Sicherheitscode, den die App dann zeigt, mit ${invitedBy || 'der einladenden Person'} vergleichen. Danach erscheinen die freigegebenen Projekte.\n\n` +
  `Die Einladung gilt 7 Tage. Wenn du niemanden dieses Namens kennst, ignoriere diese Nachricht.\n`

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
      async sendMagicLink(email, url) {
        log.info(`Anmeldelink für ${email}: ${url}`)
      },
      async sendDeletionScheduled(email, deleteAt, url) {
        log.info(`Mail an ${email}: Konto zum Löschen vorgemerkt bis ${deleteAt}${url ? ` (zurücknehmen: ${url})` : ''}`)
      },
      async sendDeletionCanceled(email) {
        log.info(`Mail an ${email}: Löschen zurückgenommen`)
      },
      async sendAccountDeleted(email) {
        log.info(`Mail an ${email}: Konto gelöscht`)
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
      async sendMagicLink(email, url) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Anmelden bei ${config.name}`, text: magicText(config.name, url) })
      },
      async sendDeletionScheduled(email, deleteAt, url) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Dein Konto wird am ${deleteAt} gelöscht`, text: deletionScheduledText(config.name, deleteAt, url) })
      },
      async sendDeletionCanceled(email) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Löschen zurückgenommen – ${config.name}`, text: deletionCanceledText(config.name) })
      },
      async sendAccountDeleted(email) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Dein Konto bei ${config.name} ist gelöscht`, text: accountDeletedText(config.name) })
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
    async sendMagicLink() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
    async sendDeletionScheduled() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
    async sendDeletionCanceled() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
    async sendAccountDeleted() {
      throw new Error('Mailversand ist abgeschaltet (MAIL_MODE=off)')
    },
  }
}
