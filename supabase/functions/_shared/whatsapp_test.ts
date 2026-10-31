import { assert, assertEquals, assertFalse, assertNotEquals } from 'jsr:@std/assert@1'
import {
  CONVERSATION_GAP_HOURS, GRAPH_API_VERSION, MAX_WHATSAPP_TEXT, NON_TEXT_REPLY,
  isExpired, messageKind, parseWebhook, sessionKey, splitMessage, toWhatsAppText,
  verifyChallenge, verifySignature, waIdToPhone,
} from './whatsapp.ts'

const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
async function sign(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, new Uint8Array(body)))
}

Deno.test('constants', () => {
  assert(GRAPH_API_VERSION.startsWith('v'))
  assertEquals(MAX_WHATSAPP_TEXT, 4096)
  assertEquals(CONVERSATION_GAP_HOURS, 24)
  assert(NON_TEXT_REPLY.length > 0)
})

Deno.test('verifySignature', async () => {
  const body = enc.encode('{"a":1}')
  const h = await sign('s3cret', body)
  assert(await verifySignature('s3cret', body, `sha256=${h}`))
  assert(await verifySignature('s3cret', body, `sha256=${h.toUpperCase()}`))
  assertFalse(await verifySignature('s3cret', body, `sha256=${'0'.repeat(64)}`))
  assertFalse(await verifySignature('s3cret', body, h))
  assertFalse(await verifySignature('s3cret', body, null))
  assertFalse(await verifySignature('s3cret', enc.encode('{"a":2}'), `sha256=${h}`))
  assertFalse(await verifySignature('s3cret', body, 'sha256=abc'))
})

Deno.test('verifyChallenge', () => {
  const p = (s: string) => new URLSearchParams(s)
  assertEquals(verifyChallenge(p('hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123'), 'tok'), '123')
  assertEquals(verifyChallenge(p('hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123'), 'tok'), null)
  assertEquals(verifyChallenge(p('hub.verify_token=tok&hub.challenge=123'), 'tok'), null)
  assertEquals(verifyChallenge(p('hub.mode=subscribe&hub.verify_token=tok'), 'tok'), null)
})

const msg = (extra: Record<string, unknown>) => ({ from: '905321234567', id: 'wamid.1', timestamp: '1760000000', ...extra })
const payload = (entries: unknown[]) => ({ object: 'whatsapp_business_account', entry: entries })
const entry = (pid: string | null, messages: unknown[], extra: Record<string, unknown> = {}) => ({
  changes: [{ field: 'messages', value: { metadata: pid ? { phone_number_id: pid } : {}, messages, ...extra } }],
})

Deno.test('parseWebhook: text and non-text', () => {
  const out = parseWebhook(payload([entry('p1', [
    msg({ type: 'text', text: { body: 'Merhaba' } }),
    msg({ id: 'w2', type: 'image', image: { id: 'x' } }),
    msg({ id: 'w3', type: 'audio' }),
    msg({ id: 'w4', type: 'location' }),
    msg({ id: 'w5', type: 'sticker' }),
    msg({ id: 'w6', type: 'unsupported' }),
    msg({ id: 'w7', type: 'reaction', reaction: { emoji: '👍' } }),
  ])]))
  assertEquals(out.length, 1)
  assertEquals(out[0].phoneNumberId, 'p1')
  const m = out[0].messages
  assertEquals(m.length, 7)
  assertEquals(m[0].text, 'Merhaba')
  assertEquals(m[0].wamid, 'wamid.1')
  assertEquals(m[0].from, '905321234567')
  assertEquals(m[0].sentAt, new Date(1760000000 * 1000))
  for (const x of m.slice(1)) assertEquals(x.text, null)
  assertEquals(m[6].type, 'reaction')
})

Deno.test('parseWebhook: statuses only, malformed, missing phone id', () => {
  assertEquals(parseWebhook(payload([entry('p1', [], { statuses: [{ id: 'x', status: 'sent' }] })])), [])
  assertEquals(parseWebhook(null), [])
  assertEquals(parseWebhook('x'), [])
  assertEquals(parseWebhook({}), [])
  assertEquals(parseWebhook(payload([entry(null, [msg({ type: 'text', text: { body: 'a' } })])])), [])
  const out = parseWebhook(payload([entry('p1', [null, 5, { type: 'text' }, msg({ type: 'text', text: { body: 'ok' } })])]))
  assertEquals(out[0].messages.length, 1)
  assertEquals(out[0].messages[0].text, 'ok')
})

Deno.test('parseWebhook: two entries x two messages', () => {
  const out = parseWebhook(payload([
    entry('p1', [msg({ id: 'a', type: 'text', text: { body: '1' } }), msg({ id: 'b', type: 'text', text: { body: '2' } })]),
    entry('p2', [msg({ id: 'c', type: 'text', text: { body: '3' } }), msg({ id: 'd', type: 'text', text: { body: '4' } })]),
  ]))
  assertEquals(out.map((b) => b.phoneNumberId), ['p1', 'p2'])
  assertEquals(out.map((b) => b.messages.length), [2, 2])
})

Deno.test('parseWebhook: blank text becomes empty string, emoji kept', () => {
  const out = parseWebhook(payload([entry('p1', [
    msg({ id: 'a', type: 'text', text: { body: '   ' } }),
    msg({ id: 'b', type: 'text', text: { body: '👍' } }),
  ])]))
  assertEquals(out[0].messages[0].text, '')
  assertEquals(out[0].messages[1].text, '👍')
})

Deno.test('sessionKey', async () => {
  const a = await sessionKey('sec', 'p1', '905321234567')
  assertEquals(a, await sessionKey('sec', 'p1', '905321234567'))
  assert(a.startsWith('wa:'))
  assertNotEquals(a, await sessionKey('sec', 'p1', '905321234568'))
  assertNotEquals(a, await sessionKey('sec', 'p2', '905321234567'))
  assertFalse(a.includes('905321234567'))
  assert(/^wa:[A-Za-z0-9_-]+$/.test(a))
})

Deno.test('waIdToPhone', () => {
  assertEquals(waIdToPhone('905321234567'), '+905321234567')
  assertEquals(waIdToPhone('15556303775'), '+15556303775')
  assertEquals(waIdToPhone('abc'), null)
})

Deno.test('isExpired', () => {
  const now = new Date('2026-10-31T12:00:00Z')
  assertFalse(isExpired(new Date(now.getTime() - (24 * 3600 - 60) * 1000), now))
  assertFalse(isExpired(new Date(now.getTime() - 24 * 3600 * 1000), now))
  assert(isExpired(new Date(now.getTime() - (24 * 3600 + 1) * 1000), now))
})

Deno.test('toWhatsAppText', () => {
  assertEquals(toWhatsAppText('**a**'), '*a*')
  assertEquals(toWhatsAppText('__a__'), '_a_')
  assertEquals(toWhatsAppText('## Başlık'), '*Başlık*')
  assertEquals(toWhatsAppText('* madde'), '- madde')
  assertEquals(toWhatsAppText('[site](https://x.y)'), 'site (https://x.y)')
  assertEquals(toWhatsAppText('Düz metin, 3 * 4.'), 'Düz metin, 3 * 4.')
})

Deno.test('splitMessage', () => {
  assertEquals(splitMessage('kısa'), ['kısa'])
  const para = 'a'.repeat(900)
  const long = Array.from({ length: 10 }, () => para).join('\n\n')
  const parts = splitMessage(long)
  assert(parts.length > 1)
  for (const p of parts) assert(p.length <= 4096)
  assertEquals(parts.join('\n\n'), long)
  const blob = 'x'.repeat(5000)
  const bp = splitMessage(blob)
  assert(bp.length >= 2)
  for (const p of bp) assert(p.length <= 4096)
  assertEquals(bp.join(''), blob)
})

Deno.test('messageKind', () => {
  assertEquals(messageKind('text'), 'text')
  assertEquals(messageKind('reaction'), 'reaction')
  assertEquals(messageKind('image'), 'non_text')
  assertEquals(messageKind('whatever'), 'non_text')
})

Deno.test('parseWebhook: strict timestamps', () => {
  for (const ts of [null, '', 'abc', 1e20, '1e20', 0, -5]) {
    const out = parseWebhook(payload([entry('p1', [msg({ type: 'text', text: { body: 'a' }, timestamp: ts })])]))
    assertEquals(out, [], `timestamp ${String(ts)}`)
  }
  const ok = parseWebhook(payload([entry('p1', [msg({ type: 'text', text: { body: 'a' }, timestamp: 1760000000 })])]))
  assertEquals(ok[0].messages.length, 1)
})

Deno.test('splitMessage: no empty parts, no lone surrogates', () => {
  const p = 'b'.repeat(3000)
  const parts = splitMessage(`${p}\n\n   \n\n${p}\n\n\n\n${p}`)
  for (const x of parts) assert(x.trim() !== '' && x.length <= 4096)
  assertEquals(splitMessage('   \n\n  \n\n'.repeat(1000)).length, 0)
  const emoji = '😀'.repeat(2500) // 5000 UTF-16 units
  const ep = splitMessage(emoji)
  assert(ep.length >= 2)
  for (const x of ep) {
    assert(x.length <= 4096)
    assert(x.isWellFormed())
  }
  assertEquals(ep.join(''), emoji)
})
