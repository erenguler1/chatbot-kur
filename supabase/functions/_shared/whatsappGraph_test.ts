import { assert, assertEquals, assertFalse, assertRejects } from 'jsr:@std/assert@1'
import { GraphError, markReadTyping, sendText } from './whatsappGraph.ts'
import { GRAPH_API_VERSION } from './whatsapp.ts'

interface Call { url: string; init: RequestInit }
function fake(status: number, body: unknown, calls: Call[]): typeof fetch {
  return ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  }) as typeof fetch
}

Deno.test('sendText posts the text body', async () => {
  const calls: Call[] = []
  await sendText({ token: 'T', phoneNumberId: '123', fetch: fake(200, {}, calls) }, '905321234567', 'Selam')
  assertEquals(calls[0].url, `https://graph.facebook.com/${GRAPH_API_VERSION}/123/messages`)
  assertEquals(calls[0].init.method, 'POST')
  const h = new Headers(calls[0].init.headers)
  assertEquals(h.get('authorization'), 'Bearer T')
  assertEquals(h.get('content-type'), 'application/json')
  assertEquals(JSON.parse(String(calls[0].init.body)), {
    messaging_product: 'whatsapp', to: '905321234567', type: 'text', text: { body: 'Selam', preview_url: false },
  })
})

Deno.test('markReadTyping posts read + typing', async () => {
  const calls: Call[] = []
  await markReadTyping({ token: 'T', phoneNumberId: '123', fetch: fake(200, {}, calls) }, 'wamid.X')
  assertEquals(JSON.parse(String(calls[0].init.body)), {
    messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.X', typing_indicator: { type: 'text' },
  })
})

Deno.test('error response throws GraphError without body or number', async () => {
  const calls: Call[] = []
  const f = fake(400, { error: { code: 131047, message: 'to 905321234567 failed' } }, calls)
  const err = await assertRejects(() => sendText({ token: 'T', phoneNumberId: '1', fetch: f }, '905321234567', 'x'), GraphError)
  assertEquals(err.status, 400)
  assertEquals(err.code, 131047)
  assertFalse(err.message.includes('905321234567'))
  assert(!err.message.includes('failed'))
})

Deno.test('unparseable error body gives null code', async () => {
  const f = (() => Promise.resolve(new Response('oops', { status: 502 }))) as typeof fetch
  const err = await assertRejects(() => markReadTyping({ token: 'T', phoneNumberId: '1', fetch: f }, 'w'), GraphError)
  assertEquals(err.status, 502)
  assertEquals(err.code, null)
})

Deno.test('timeout surfaces as GraphError without details and passes a signal', async () => {
  let signal: AbortSignal | null | undefined
  const f = ((_u: string, init?: RequestInit) => {
    signal = init?.signal
    return Promise.reject(new DOMException('to 905321234567 timed out', 'TimeoutError'))
  }) as unknown as typeof fetch
  const err = await assertRejects(() => sendText({ token: 'T', phoneNumberId: '1', fetch: f }, '905321234567', 'x'), GraphError)
  assertEquals(err.status, 0)
  assertEquals(err.code, null)
  assertFalse(err.message.includes('905321234567'))
  assert(signal instanceof AbortSignal)
})
