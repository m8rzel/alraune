// Errors of the subscription layer; subclasses of HttpError that the error handler in app.ts outputs unchanged as ErrorWire.
import { HttpError } from '../http'

/** Tier limit reached → 402 { code:'limit', error:'Free allows 2 devices – upgrade under Billing' } */
export class LimitError extends HttpError {
  constructor(message: string) {
    super(402, 'limit', message)
  }
}

/** Webhook with missing, wrong or expired signature → 400 */
export class WebhookSignatureError extends HttpError {
  constructor(message = 'Invalid webhook signature') {
    super(400, 'invalid', message)
  }
}
