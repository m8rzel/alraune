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

/** Point in time for mails and messages: "January 1, 2027, 11:00 CET" (Berlin time, zone named) */
export function formatDeleteAt(t: number): string {
  const d = new Date(t)
  const date = d.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' })
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin', timeZoneName: 'short' })
  return `${date}, ${time}`
}

export const deletionScheduledText = (server: string, deleteAt: string, url: string | null): string =>
  `Your account at ${server} is scheduled for deletion. On ${deleteAt} it will be deleted permanently – ` +
  `along with all data the server stores for your account.\n\n` +
  `Until then the account is locked: the app no longer syncs, and the data on your devices stays untouched.\n\n` +
  `To undo this: sign in on the account pages${url ? ` (${url})` : ''} and click "Cancel deletion".\n\n` +
  `If this wasn't you, cancel the deletion and get in touch with us.\n`
export const deletionCanceledText = (server: string): string =>
  `The deletion of your account at ${server} has been canceled. Your account is unlocked again and the app syncs again.\n\n` +
  `If this wasn't you, sign in on the account pages and check your passkeys and devices.\n`
export const accountDeletedText = (server: string): string =>
  `Your account at ${server} has been deleted, along with all data the server stored for your account. ` +
  `The data on your devices stays untouched. Server backups rotate; the account disappears from them once their retention period ends.\n\n` +
  `You can create a new, empty account with the same address at any time.\n`

const magicText = (server: string, url: string): string =>
  `Use this link to sign in to the account pages of ${server}:\n\n${url}\n\n` +
  `It is valid for 15 minutes and can only be used once. If you didn't want to sign in, ignore this message.\n`

const inviteText = (server: string, invitedBy: string): string =>
  `${invitedBy || 'Someone'} has invited you to an organization on ${server}.\n\n` +
  `How to accept:\n` +
  `1. Open Alraune (download: https://alraune.work).\n` +
  `2. Settings → Storage & keys → choose the same service (${server}) and sign in with this address.\n` +
  `3. The first time, "Create keys": back up the 24 words. If you already have an account, signing in is enough.\n` +
  `4. Settings → Organization → accept the invitation.\n` +
  `5. Compare the security code the app then shows with ${invitedBy || 'the person who invited you'}. After that, the shared projects appear.\n\n` +
  `The invitation is valid for 7 days. If you don't know anyone by this name, ignore this message.\n`

export interface LogSink {
  info(msg: string): void
}

export function createMailer(config: Config, log: LogSink): Mailer {
  if (config.mailMode === 'log') {
    return {
      async sendLoginCode(email, code) {
        log.info(`Sign-in code for ${email}: ${code}`)
      },
      async sendInvite(email, invitedBy) {
        log.info(`Invitation for ${email} from ${invitedBy || 'unknown'}`)
      },
      async sendMagicLink(email, url) {
        log.info(`Sign-in link for ${email}: ${url}`)
      },
      async sendDeletionScheduled(email, deleteAt, url) {
        log.info(`Mail to ${email}: account scheduled for deletion on ${deleteAt}${url ? ` (undo: ${url})` : ''}`)
      },
      async sendDeletionCanceled(email) {
        log.info(`Mail to ${email}: deletion canceled`)
      },
      async sendAccountDeleted(email) {
        log.info(`Mail to ${email}: account deleted`)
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
          subject: `Your sign-in code for ${config.name}`,
          text: `Your sign-in code: ${code}\n\nIt is valid for 15 minutes. If you didn't want to sign in, ignore this message.\n`,
        })
      },
      async sendInvite(email, invitedBy) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Invitation to ${config.name}`, text: inviteText(config.name, invitedBy) })
      },
      async sendMagicLink(email, url) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Sign in to ${config.name}`, text: magicText(config.name, url) })
      },
      async sendDeletionScheduled(email, deleteAt, url) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Your account will be deleted on ${deleteAt}`, text: deletionScheduledText(config.name, deleteAt, url) })
      },
      async sendDeletionCanceled(email) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Deletion canceled – ${config.name}`, text: deletionCanceledText(config.name) })
      },
      async sendAccountDeleted(email) {
        await transport.sendMail({ from: config.mailFrom, to: email, subject: `Your account at ${config.name} has been deleted`, text: accountDeletedText(config.name) })
      },
    }
  }
  return {
    async sendLoginCode() {
      throw new Error('Sending mail is disabled (MAIL_MODE=off)')
    },
    async sendInvite() {
      throw new Error('Sending mail is disabled (MAIL_MODE=off)')
    },
    async sendMagicLink() {
      throw new Error('Sending mail is disabled (MAIL_MODE=off)')
    },
    async sendDeletionScheduled() {
      throw new Error('Sending mail is disabled (MAIL_MODE=off)')
    },
    async sendDeletionCanceled() {
      throw new Error('Sending mail is disabled (MAIL_MODE=off)')
    },
    async sendAccountDeleted() {
      throw new Error('Sending mail is disabled (MAIL_MODE=off)')
    },
  }
}
