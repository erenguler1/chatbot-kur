import { assertEquals } from 'jsr:@std/assert@1'
import { CUSTOMER_ERROR_MESSAGE } from '../../supabase/functions/_shared/errors.ts'
import { WIDGET_ERROR_MESSAGE, widgetErrorMessage } from './widgetError.ts'

Deno.test('widget and server use the same fixed error sentence', () => {
  assertEquals(WIDGET_ERROR_MESSAGE, CUSTOMER_ERROR_MESSAGE)
})

Deno.test('only customer-facing statuses show the server text', () => {
  assertEquals(widgetErrorMessage(429, { error: 'Çok fazla mesaj gönderdin, biraz bekle' }), 'Çok fazla mesaj gönderdin, biraz bekle')
  assertEquals(widgetErrorMessage(403, { error: 'Bu bot şu anda erişime kapalı' }), 'Bu bot şu anda erişime kapalı')
})

Deno.test('server errors and unexpected bodies show the fixed sentence', () => {
  assertEquals(widgetErrorMessage(500, { error: 'Your credit balance is too low to access the Anthropic API.' }), WIDGET_ERROR_MESSAGE)
  assertEquals(widgetErrorMessage(400, { error: 'Geçersiz session' }), WIDGET_ERROR_MESSAGE)
  assertEquals(widgetErrorMessage(429, {}), WIDGET_ERROR_MESSAGE)
  assertEquals(widgetErrorMessage(403, null), WIDGET_ERROR_MESSAGE)
})
