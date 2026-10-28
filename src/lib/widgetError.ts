// What the customer widget shows when public-chat fails. Only the messages
// written for customers pass through (bot switched off: 403, rate limit: 429);
// anything else — server errors, model/API errors, network — is the fixed
// sentence, so no technical detail reaches the customer. Same text as
// CUSTOMER_ERROR_MESSAGE in supabase/functions/_shared/errors.ts.
export const WIDGET_ERROR_MESSAGE =
  'Şu an cevap veremiyoruz, lütfen biraz sonra tekrar deneyin veya işletmeye doğrudan ulaşın.'

const CUSTOMER_FACING_STATUSES = new Set([403, 429])

export function widgetErrorMessage(status: number, body: unknown): string {
  if (
    CUSTOMER_FACING_STATUSES.has(status) &&
    body !== null &&
    typeof body === 'object' &&
    'error' in body &&
    typeof body.error === 'string'
  ) {
    return body.error
  }
  return WIDGET_ERROR_MESSAGE
}
