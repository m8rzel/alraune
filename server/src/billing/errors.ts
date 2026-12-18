// Fehler der Abo-Schicht; Unterklassen von HttpError, die der Fehler-Handler in app.ts unverändert als ErrorWire ausgibt.
import { HttpError } from '../http'

/** Grenze der Stufe erreicht → 402 { code:'limit', error:'Free erlaubt 2 Geräte – Upgrade unter Abo' } */
export class LimitError extends HttpError {
  constructor(message: string) {
    super(402, 'limit', message)
  }
}

/** Webhook mit fehlender, falscher oder abgelaufener Signatur → 400 */
export class WebhookSignatureError extends HttpError {
  constructor(message = 'Webhook-Signatur ungültig') {
    super(400, 'invalid', message)
  }
}
