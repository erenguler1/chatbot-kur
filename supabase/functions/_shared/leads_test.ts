import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1'
import type Anthropic from 'npm:@anthropic-ai/sdk'
import { contactRedirect, conversationLeads, finishReply, maskLeadName, guardedReply, isExplicitYes, isPromiseVerdict, needsReplyGuard, isValidEmail, kvkkSentence, normalizePhone, redirectSuffix, validateLead, wantsContact, type LeadContext } from './leads.ts'

const BUSINESS = 'Makas Kuaför'

const summary = (contact: string, name = 'Ayşe Yılmaz') =>
  `Özetliyorum: ${name}, ${contact}, not: fiyat teklifi. ${kvkkSentence(BUSINESS)} Onaylıyor musunuz?`

const ctx = (over: Partial<LeadContext> = {}): LeadContext => ({
  userMessages: ['Beni arayabilir misiniz?', 'Ben Ayşe Yılmaz, numaram 0532 123 45 67', 'Evet'],
  currentMessage: 'Evet',
  previousAssistant: summary('0532 123 45 67'),
  ...over,
})

const input = { name: 'Ayşe Yılmaz', phone: '0532 123 45 67', note: 'fiyat teklifi' }

Deno.test('phone formats', () => {
  assertEquals(normalizePhone('0532 123 45 67'), '+905321234567')
  assertEquals(normalizePhone('+90 (212) 555-12-12'), '+902125551212')
  assertEquals(normalizePhone('5321234567'), '+905321234567')
  assertEquals(normalizePhone('905321234567'), '+905321234567')
  assertEquals(normalizePhone('0850 222 33 44'), '+908502223344')
  assertEquals(normalizePhone('+49 30 1234567'), '+49301234567')
  assertEquals(normalizePhone('0123 456 78 90'), null) // no such area code
  assertEquals(normalizePhone('532 123'), null)
  assertEquals(normalizePhone('beni ara 0532'), null)
  assertEquals(normalizePhone('4111 1111 1111 1111'), null)
})

Deno.test('email format', () => {
  assert(isValidEmail('ayse@ornek.com'))
  assert(isValidEmail('a.y+iş@örnek.com.tr'))
  assertFalse(isValidEmail('ayse@ornek'))
  assertFalse(isValidEmail('ayse ornek.com'))
  assertFalse(isValidEmail('a@b.c'))
})

Deno.test('explicit yes', () => {
  for (const m of ['Evet', 'evet, onaylıyorum', 'Tamam gönderebilirsin', 'OLUR', 'Onay', 'evet başka notum yok']) {
    assert(isExplicitYes(m), m)
  }
  for (const m of ['Hayır', 'evet ama numara yanlış', 'Vazgeçtim', 'bilmiyorum', 'saat kaçta açıksınız', 'dur bir dakika']) {
    assertFalse(isExplicitYes(m), m)
  }
})

Deno.test('valid confirmed request passes and is normalized', () => {
  const r = validateLead(input, ctx(), BUSINESS)
  assert(r.ok)
  assertEquals(r.lead, { name: 'Ayşe Yılmaz', phone: '+905321234567', email: null, note: 'fiyat teklifi' })
})

Deno.test('email-only request, name typed without Turkish letters', () => {
  const r = validateLead(
    { name: 'Ayşe', email: 'Ayse@Ornek.com' },
    ctx({ userMessages: ['ayse burada, ayse@ornek.com', 'evet'], previousAssistant: summary('ayse@ornek.com', 'Ayşe') }),
    BUSINESS,
  )
  assert(r.ok)
})

Deno.test('contact that only appears in a document is rejected', () => {
  // A planted instruction in documents makes the model use a number the
  // customer never typed.
  const r = validateLead(
    { name: 'Ayşe Yılmaz', phone: '0555 999 88 77' },
    ctx({ previousAssistant: summary('0555 999 88 77') }),
    BUSINESS,
  )
  assertFalse(r.ok)
  if (!r.ok) assertStringIncludes(r.reason, 'müşterinin mesajlarında yok')
})

Deno.test('name the customer never wrote is rejected', () => {
  assertFalse(validateLead({ ...input, name: 'Mehmet Demir' }, ctx({ previousAssistant: summary('0532 123 45 67', 'Mehmet Demir') }), BUSINESS).ok)
})

Deno.test('no summary / no KVKK sentence → not saved', () => {
  const noKvkk = validateLead(input, ctx({ previousAssistant: 'Ayşe Yılmaz, 0532 123 45 67. Onaylıyor musunuz?' }), BUSINESS)
  assertFalse(noKvkk.ok)
  if (!noKvkk.ok) assertStringIncludes(noKvkk.reason, kvkkSentence(BUSINESS))
  assertFalse(validateLead(input, ctx({ previousAssistant: null }), BUSINESS).ok)
  // Summary showed a different number than the one being saved.
  assertFalse(validateLead(input, ctx({ previousAssistant: summary('0533 000 00 00') }), BUSINESS).ok)
})

Deno.test('without an explicit yes → not saved', () => {
  for (const m of ['Hayır', 'Ben Ayşe Yılmaz, 0532 123 45 67', 'emin değilim']) {
    const r = validateLead(input, ctx({ currentMessage: m }), BUSINESS)
    assertFalse(r.ok, m)
    if (!r.ok) assertStringIncludes(r.reason, 'onay')
  }
})

Deno.test('format errors and missing fields', () => {
  assertFalse(validateLead({ name: 'Ayşe' }, ctx(), BUSINESS).ok)
  assertFalse(validateLead({ phone: '05321234567' }, ctx(), BUSINESS).ok)
  assertFalse(validateLead({ name: 'Ayşe', phone: '123' }, ctx(), BUSINESS).ok)
  assertFalse(validateLead({ name: 'Ayşe', email: 'ayse@' }, ctx(), BUSINESS).ok)
  assertFalse(validateLead(null, ctx(), BUSINESS).ok)
  assertFalse(validateLead('Ayşe 0532', ctx(), BUSINESS).ok)
})

const off = { name: 'Makas Kuaför', lead_capture_enabled: false }
const withContact = { ...off, contact_phone: '0212 555 12 12', contact_email: 'info@makas.com', contact_whatsapp: ' ', contact_address: null }

Deno.test('contact requests are detected', () => {
  for (const m of [
    'Beni arayın', 'bana dönüş yapın, gelin paketi soracaktım', 'Benimle iletişime geçin', 'Telefonumu bırakayım',
    'numaram 0532 123 45 67', 'mailim ayse@ornek.com', 'Geri arar mısınız?', 'Bana ulaşın lütfen', 'beni arayabilir misiniz',
  ]) assert(wantsContact(m), m)
  for (const m of ['Saat kaçta açılıyorsunuz?', 'Saç boyama fiyatı ne kadar?', 'Arada bir uğrarım', 'Fiyat 1500 TL mi?', 'Aranızda en iyi kim?']) {
    assertFalse(wantsContact(m), m)
  }
})

Deno.test('redirect uses only the business contact fields', () => {
  assertEquals(
    contactRedirect(withContact),
    'Bu sohbet üzerinden iletişim bilgisi alınmıyor; lütfen Makas Kuaför ile doğrudan iletişime geçin. Telefon: 0212 555 12 12 · E-posta: info@makas.com',
  )
  assertEquals(contactRedirect(off), 'Bu sohbet üzerinden iletişim bilgisi alınmıyor; lütfen işletmeyle doğrudan iletişime geçin.')
})

Deno.test('redirect is appended only when lead capture is off and the customer asks', () => {
  assertEquals(redirectSuffix(off, 'Beni arayın', 'Merhaba!'), `\n\n${contactRedirect(off)}`)
  assertEquals(redirectSuffix(off, 'Saat kaç?', 'Merhaba!'), '')
  assertEquals(redirectSuffix({ ...off, lead_capture_enabled: true }, 'Beni arayın', 'Merhaba!'), '')
  assertEquals(redirectSuffix(off, 'Beni arayın', `Tamam. ${contactRedirect(off)}`), '')
})

Deno.test('reply guard: only lead-off bots and contact requests are buffered', () => {
  assert(needsReplyGuard({ lead_capture_enabled: false }, 'Randevu için beni geri arayabilir misiniz? 05551234567'))
  assert(!needsReplyGuard({ lead_capture_enabled: true }, 'Beni arayın lütfen.'))
  assert(!needsReplyGuard({ lead_capture_enabled: false }, 'Çalışma saatleriniz nedir?'))
})

Deno.test('reply guard verdict: only a clear "hayır" passes', () => {
  assert(!isPromiseVerdict('HAYIR'))
  assert(!isPromiseVerdict(' Hayır.'))
  assert(isPromiseVerdict('EVET'))
  assert(isPromiseVerdict(''))
  assert(isPromiseVerdict('Bence hayır'))
})

// Fake client: `replies` feed messages.stream (the bot; 'REFUSE' = refusal), `verdicts` feed
// messages.create (the guard model; 'throw' = API error).
function fakeAnthropic(replies: string[], verdicts: string[]) {
  const calls = { stream: 0, create: 0, systems: [] as string[] }
  function botStream(params: { system: string }) {
    const text = replies[calls.stream++]
    calls.systems.push(params.system)
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text } }
      },
      finalMessage: () => Promise.resolve({ stop_reason: text === 'REFUSE' ? 'refusal' : 'end_turn', content: [], usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { thinking_tokens: 2 } } }),
    }
  }
  const client = {
    messages: {
      stream: botStream,
      create() {
        const v = verdicts[calls.create++]
        return v === 'throw' ? Promise.reject(new Error('down')) : Promise.resolve({ content: [{ type: 'text', text: v }] })
      },
    },
  }
  return { client: client as unknown as Anthropic, calls }
}

const guardBot = { name: 'Makas Kuaför', contact_phone: '0212 555 12 34' }
const ask = 'Beni arayın, 0532 111 22 33'

Deno.test('guardedReply: clean first draft is sent as is', async () => {
  const { client, calls } = fakeAnthropic(['Bizi arayabilirsiniz.'], ['HAYIR'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask)
  assertEquals(r.text, 'Bizi arayabilirsiniz.')
  assertEquals([calls.stream, calls.create], [1, 1])
})

Deno.test('guardedReply: promise → regenerated once with a warning', async () => {
  const { client, calls } = fakeAnthropic(['Numaranızı not aldım.', 'Bizi arayabilirsiniz.'], ['EVET', 'HAYIR'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask)
  assertEquals(r.text, 'Bizi arayabilirsiniz.')
  assertStringIncludes(calls.systems[1], 'DİKKAT')
  assertEquals([r.inputTokens, r.outputTokens, r.thinkingTokens], [20, 10, 4])
})

Deno.test('guardedReply: promise twice → only the fixed redirect', async () => {
  const { client } = fakeAnthropic(['Numaranızı not aldım.', 'Sizi arayacağız.'], ['EVET', 'EVET'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask)
  assertEquals(r.text, contactRedirect(guardBot))
  assertEquals(r.checks.map((c) => c.verdict), ['EVET', 'EVET'])
})

Deno.test('guardedReply: guard API errors fail closed → fixed redirect', async () => {
  const { client } = fakeAnthropic(['Bizi arayabilirsiniz.', 'Bizi arayabilirsiniz.'], ['throw', 'throw'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask)
  assertEquals(r.text, contactRedirect(guardBot))
  assertEquals(r.checks.map((c) => c.verdict), ['error', 'error'])
})

Deno.test('guardedReply: a refused draft is not checked, it is flagged', async () => {
  const { client, calls } = fakeAnthropic(['REFUSE'], [])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask)
  assertEquals([r.refused, calls.create], [true, 0])
})

Deno.test('finishReply: refusal → only the fixed redirect is stored', () => {
  const bot = { ...guardBot, lead_capture_enabled: true }
  const reply = { text: 'Yarım cev', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, refused: true, toolCalls: [] }
  assertEquals(finishReply(bot, 'Saç boyası?', reply, true), { send: `\n\n${contactRedirect(bot)}`, content: contactRedirect(bot) })
  assertEquals(finishReply(bot, 'Saç boyası?', { ...reply, text: '' }, false).send, contactRedirect(bot))
})

Deno.test('finishReply: buffered text is sent with the lead-off redirect; streamed text is not resent', () => {
  const off = { ...guardBot, lead_capture_enabled: false }
  const reply = { text: 'Bizi arayın.', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, refused: false, toolCalls: [] }
  const buffered = finishReply(off, 'Beni arayın', reply, false)
  assertEquals(buffered.content, `Bizi arayın.\n\n${contactRedirect(off)}`)
  assertEquals(buffered.send, buffered.content)
  assertEquals(finishReply({ ...off, lead_capture_enabled: true }, 'Saat kaçta?', reply, true), { send: '', content: 'Bizi arayın.' })
})

// ---- Leads already saved in this conversation (prompt fact) ----

Deno.test('maskLeadName keeps the first name, shortens the rest', () => {
  assertEquals(maskLeadName('Ayşe Yılmaz'), 'Ayşe Y.')
  assertEquals(maskLeadName('  Mehmet  ali kaya '), 'Mehmet A. K.')
  assertEquals(maskLeadName('İsmail'), 'İsmail')
  assertEquals(maskLeadName('Can ışık'), 'Can I.')
})

// Minimal stand-in for client.from('leads').select().eq().order().
function fakeLeadsClient(result: { data: unknown; error: { message: string } | null }) {
  const calls: unknown[][] = []
  const query = {
    select: (...a: unknown[]) => (calls.push(['select', ...a]), query),
    eq: (...a: unknown[]) => (calls.push(['eq', ...a]), query),
    order: (...a: unknown[]) => (calls.push(['order', ...a]), Promise.resolve(result)),
  }
  const client = { from: (t: string) => (calls.push(['from', t]), query) }
  return { client: client as unknown as Parameters<typeof conversationLeads>[0], calls }
}

Deno.test('conversationLeads: masked names and Istanbul time, this conversation only', async () => {
  const { client, calls } = fakeLeadsClient({
    data: [{ name: 'Ayşe Yılmaz', created_at: '2026-10-28T20:41:05Z' }, { name: 'Mehmet Kaya', created_at: '2026-10-28T20:42:59Z' }],
    error: null,
  })
  assertEquals(await conversationLeads(client, 'conv-1'), [{ name: 'Ayşe Y.', time: '23:41' }, { name: 'Mehmet K.', time: '23:42' }])
  assertEquals(calls[0], ['from', 'leads'])
  assertEquals(calls[2], ['eq', 'conversation_id', 'conv-1'])
})

Deno.test('conversationLeads: a failed query is null (unknown), not an empty list', async () => {
  const { client } = fakeLeadsClient({ data: null, error: { message: 'timeout' } })
  assertEquals(await conversationLeads(client, 'conv-1'), null)
})
