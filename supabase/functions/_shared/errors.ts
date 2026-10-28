// Customers (public-chat widget) see this fixed sentence for any server or
// model error; the detail goes to the function log only. A raw API error
// ("Your credit balance is too low…") once reached the widget as is.
// The widget has the same text (src/lib/widgetError.ts; widgetError_test.ts checks).
export const CUSTOMER_ERROR_MESSAGE =
  'Şu an cevap veremiyoruz, lütfen biraz sonra tekrar deneyin veya işletmeye doğrudan ulaşın.'
