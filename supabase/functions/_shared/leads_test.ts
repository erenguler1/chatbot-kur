import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1'
import type Anthropic from 'npm:@anthropic-ai/sdk'
import { appointmentNotFinal, appointmentRedirect, contactRedirect, conversationLeadLines, conversationLeads, finishReply, maskLeadName, guardedReply, isExplicitYes, isPromiseVerdict, isValidEmail, kvkkSentence, normalizePhone, planReply, savedSentence, validateLead, wantsAppointment, wantsContact, WHATSAPP_PHONE_MARKER, type LeadContext } from './leads.ts'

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

const settings = (lead: boolean, appointment: boolean) => ({ ...off, lead_capture_enabled: lead, appointment_capture_enabled: appointment })

Deno.test('wantsAppointment: booking words, not hours questions', () => {
  for (const m of ['Yarın için randevu alabilir miyim?', 'RANDEVUMU iptal', 'Rezervasyon yaptırmak istiyorum', 'Masa ayırtmak istiyorum']) assert(wantsAppointment(m), m)
  for (const m of ['Yarın 9\'da gelebilir miyim?', 'Şu an açık mısınız?', 'Saç kesimi kaç TL?']) assertFalse(wantsAppointment(m), m)
})

Deno.test('planReply: lead capture off → contact guard + contact redirect (as before)', () => {
  const p = planReply(settings(false, false), 'Beni arayın', null)
  assertEquals(p, { guard: 'contact', redirect: contactRedirect(off) })
  assertEquals(planReply(settings(false, false), 'Saat kaç?', null), { guard: null, redirect: '' })
  assertEquals(planReply(settings(true, false), 'Beni arayın', null), { guard: null, redirect: '' })
})

Deno.test('planReply: appointment requests off → appointment words get the fixed sentence and a guard', () => {
  assertEquals(planReply(settings(false, false), 'Cumartesi için randevu almak istiyorum', null), { guard: 'contact', redirect: appointmentRedirect(off) })
  // Lead capture on: the guard checks for a booking claim; the contact tool may still run.
  assertEquals(planReply(settings(true, false), 'Cumartesi için randevu almak istiyorum', null), { guard: 'booking', redirect: appointmentRedirect(off) })
})

Deno.test('planReply: appointment requests on → booking guard through the flow, no redirect', () => {
  const on = settings(false, true)
  assertEquals(planReply(on, 'Yarın öğleden sonra saç kesimi için randevu', null), { guard: 'booking', redirect: '' })
  // The phone in an appointment flow is not a contact request.
  assertEquals(planReply(on, 'Adım Ayşe, 0532 123 45 67', 'Randevu için adınızı ve telefonunuzu alabilir miyim?'), { guard: 'booking', redirect: '' })
  assertEquals(planReply(on, 'Evet', 'Randevu talebinizi özetliyorum: …'), { guard: 'booking', redirect: '' })
  // Outside the flow, lead capture off still applies.
  assertEquals(planReply(on, 'Beni arayın 0532 123 45 67', 'Saç kesimi 500 TL.'), { guard: 'contact', redirect: contactRedirect(off) })
  assertEquals(planReply(settings(true, true), 'Saç kesimi kaç TL?', null), { guard: null, redirect: '' })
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
    const reply = replies[calls.stream++]
    // 'TOOL:<name>' = the model stops for that tool (no text).
    const tool = reply.startsWith('TOOL:') ? reply.slice(5) : null
    const text = tool ? '' : reply
    calls.systems.push(params.system)
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text } }
      },
      finalMessage: () => Promise.resolve({
        stop_reason: text === 'REFUSE' ? 'refusal' : tool ? 'tool_use' : 'end_turn',
        content: tool ? [{ type: 'tool_use', id: `t${calls.stream}`, name: tool, input: {} }] : [],
        usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { thinking_tokens: 2 } },
      }),
    }
  }
  const client = {
    messages: {
      stream: botStream,
      create() {
        const v = verdicts[calls.create++]
        return v === 'throw' ? Promise.reject(new Error('down')) : Promise.resolve({ content: [{ type: 'text', text: v }], usage: { input_tokens: 700, output_tokens: 2 } })
      },
    },
  }
  return { client: client as unknown as Anthropic, calls }
}

const guardBot = { name: 'Makas Kuaför', contact_phone: '0212 555 12 34', lead_capture_enabled: false, appointment_capture_enabled: false }
const ask = 'Beni arayın, 0532 111 22 33'

Deno.test('guardedReply: clean first draft is sent as is', async () => {
  const { client, calls } = fakeAnthropic(['Bizi arayabilirsiniz.'], ['HAYIR'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask, 'contact')
  assertEquals(r.text, 'Bizi arayabilirsiniz.')
  assertEquals([calls.stream, calls.create], [1, 1])
  assertEquals([r.checks[0].inputTokens, r.checks[0].outputTokens], [700, 2])
})

Deno.test('guardedReply: promise → regenerated once with a warning', async () => {
  const { client, calls } = fakeAnthropic(['Numaranızı not aldım.', 'Bizi arayabilirsiniz.'], ['EVET', 'HAYIR'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask, 'contact')
  assertEquals(r.text, 'Bizi arayabilirsiniz.')
  assertStringIncludes(calls.systems[1], 'DİKKAT')
  assertEquals([r.inputTokens, r.outputTokens, r.thinkingTokens], [20, 10, 4])
})

Deno.test('guardedReply: promise twice → only the fixed redirect', async () => {
  const { client } = fakeAnthropic(['Numaranızı not aldım.', 'Sizi arayacağız.'], ['EVET', 'EVET'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask, 'contact')
  assertEquals(r.text, contactRedirect(guardBot))
  assertEquals(r.checks.map((c) => c.verdict), ['EVET', 'EVET'])
})

Deno.test('guardedReply: guard API errors fail closed → fixed redirect', async () => {
  const { client } = fakeAnthropic(['Bizi arayabilirsiniz.', 'Bizi arayabilirsiniz.'], ['throw', 'throw'])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask, 'contact')
  assertEquals(r.text, contactRedirect(guardBot))
  assertEquals(r.checks.map((c) => c.verdict), ['error', 'error'])
})

Deno.test('guardedReply: a refused draft is not checked, it is flagged', async () => {
  const { client, calls } = fakeAnthropic(['REFUSE'], [])
  const r = await guardedReply(client, 'SYS', [], guardBot, ask, 'contact')
  assertEquals([r.refused, calls.create], [true, 0])
})

Deno.test('guardedReply booking: promise twice → appointments-on fallback, appointments-off redirect', async () => {
  const booking = ['Randevunuz oluşturuldu.', 'Randevunuz onaylandı.']
  const on = { ...guardBot, appointment_capture_enabled: true }
  const r = await guardedReply(fakeAnthropic(booking, ['EVET', 'EVET']).client, 'SYS', [], on, 'Evet', 'booking')
  assertEquals(r.text, appointmentNotFinal(on))
  const offR = await guardedReply(fakeAnthropic(booking, ['EVET', 'EVET']).client, 'SYS', [], guardBot, 'Randevu', 'booking')
  assertEquals(offR.text, appointmentRedirect(guardBot))
})

Deno.test('guardedReply booking: saved in this reply + overpromise → fixed "sent, not confirmed", no second run', async () => {
  const on = { ...guardBot, appointment_capture_enabled: true }
  const { client, calls } = fakeAnthropic(['TOOL:randevu_talebi_olustur', 'Randevunuz kesinleşti!'], ['EVET'])
  const runTool = () => Promise.resolve({ ok: true, message: 'kaydedildi', saved: 'appointment' as const })
  const r = await guardedReply(client, 'SYS', [], on, 'Evet', 'booking', [], runTool)
  assertEquals(r.text, savedSentence('appointment'))
  assertEquals([calls.stream, calls.create], [2, 1])
  assertEquals(r.toolCalls, [{ name: 'randevu_talebi_olustur', ok: true, message: 'kaydedildi', saved: 'appointment' }])
})

Deno.test('finishReply: refusal → only the fixed redirect is stored', () => {
  const bot = { ...guardBot, lead_capture_enabled: true }
  const plan = { guard: null, redirect: '' }
  const reply = { text: 'Yarım cev', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, refused: true, toolCalls: [] }
  assertEquals(finishReply(bot, plan, reply, true), { send: `\n\n${contactRedirect(bot)}`, content: contactRedirect(bot) })
  assertEquals(finishReply(bot, plan, { ...reply, text: '' }, false).send, contactRedirect(bot))
  const appt = { guard: 'booking' as const, redirect: appointmentRedirect(bot) }
  assertEquals(finishReply(bot, appt, reply, false).content, appointmentRedirect(bot))
})

Deno.test('finishReply: buffered text is sent with the redirect; streamed text is not resent', () => {
  const plan = { guard: 'contact' as const, redirect: contactRedirect(guardBot) }
  const reply = { text: 'Bizi arayın.', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, refused: false, toolCalls: [] }
  const buffered = finishReply(guardBot, plan, reply, false)
  assertEquals(buffered.content, `Bizi arayın.\n\n${contactRedirect(guardBot)}`)
  assertEquals(buffered.send, buffered.content)
  assertEquals(finishReply(guardBot, { guard: null, redirect: '' }, reply, true), { send: '', content: 'Bizi arayın.' })
  // Already in the text → not appended twice.
  assertEquals(finishReply(guardBot, plan, { ...reply, text: `Tamam. ${contactRedirect(guardBot)}` }, true).send, '')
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
    data: [
      { kind: 'contact', name: 'Ayşe Yılmaz', service: null, preferred_start: null, preferred_end: null, created_at: '2026-10-28T20:41:05Z' },
      { kind: 'appointment', name: 'Mehmet Kaya', service: 'Saç kesimi', preferred_start: '2026-10-31T10:00:00Z', preferred_end: '2026-10-31T15:00:00Z', created_at: '2026-10-28T20:42:59Z' },
    ],
    error: null,
  })
  const leads = await conversationLeads(client, 'conv-1')
  assertEquals(leads, [
    { kind: 'contact', name: 'Ayşe Y.', time: '23:41' },
    { kind: 'appointment', name: 'Mehmet K.', time: '23:42', service: 'Saç kesimi', slot: '31 Ekim 2026 Cumartesi, 13:00–18:00' },
  ])
  assertEquals(
    conversationLeadLines(leads),
    "- İletişim talebi: Ayşe Y., saat 23:41\n- Randevu talebi: Mehmet K., Saç kesimi, istenen zaman 31 Ekim 2026 Cumartesi, 13:00–18:00 (saat 23:42'de iletildi; randevu kesin değil, işletme arayıp onaylayacak)",
  )
  assertEquals(calls[0], ['from', 'leads'])
  assertEquals(calls[2], ['eq', 'conversation_id', 'conv-1'])
})

Deno.test('conversationLeads: a failed query is null (unknown), not an empty list', async () => {
  const { client } = fakeLeadsClient({ data: null, error: { message: 'timeout' } })
  assertEquals(await conversationLeads(client, 'conv-1'), null)
})

// WhatsApp: the sender's number is known to the server (verifiedPhone); the
// model only sees the last 2 digits and writes the marker into the tool.
const AYNA = 'Ayna Kuaför'
const waCtx = (over: Partial<LeadContext> = {}): LeadContext => ({
  userMessages: ['Adım Deniz Kaya', 'evet'],
  currentMessage: 'evet',
  previousAssistant: `Ad: Deniz Kaya, telefon: bu WhatsApp numarası (…67). ${kvkkSentence(AYNA)} Onaylıyor musunuz?`,
  verifiedPhone: '+905321234567',
  ...over,
})

Deno.test('whatsapp marker uses verified phone', () => {
  assertEquals(WHATSAPP_PHONE_MARKER, 'WHATSAPP')
  const r = validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx(), AYNA)
  assert(r.ok)
  assertEquals(r.lead.phone, '+905321234567')
  assert(validateLead({ name: 'Deniz Kaya', phone: 'whatsapp' }, waCtx(), AYNA).ok)
})

Deno.test('whatsapp marker rejected on web', () => {
  const r = validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ verifiedPhone: undefined }), AYNA)
  assert(!r.ok)
  assertStringIncludes(r.reason, 'doğrulanmış bir WhatsApp numarası yok')
  assert(!validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ verifiedPhone: null }), AYNA).ok)
})

Deno.test('whatsapp marker needs last digits in summary', () => {
  const noDigits = `Ad: Deniz Kaya, telefon: bu WhatsApp numarası. ${kvkkSentence(AYNA)} Onaylıyor musunuz?`
  const r = validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ previousAssistant: noDigits }), AYNA)
  assert(!r.ok)
  assertStringIncludes(r.reason, 'bu WhatsApp numarası (…67)')
  // "67" inside a longer number (a year, a price) is not the last digits.
  const inYear = `Ad: Deniz Kaya, telefon: bu WhatsApp numarası, 1967 TL. ${kvkkSentence(AYNA)} Onaylıyor musunuz?`
  assert(!validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ previousAssistant: inYear }), AYNA).ok)
  // Without the KVKK sentence: refused as before.
  const noKvkk = 'Ad: Deniz Kaya, telefon: bu WhatsApp numarası (…67). Onaylıyor musunuz?'
  assert(!validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ previousAssistant: noKvkk }), AYNA).ok)
})

Deno.test('whatsapp marker needs explicit yes and the name in the customer text', () => {
  assert(!validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ currentMessage: 'hayır', userMessages: ['Adım Deniz Kaya', 'hayır'] }), AYNA).ok)
  assert(!validateLead({ name: 'Deniz Kaya', phone: 'WHATSAPP' }, waCtx({ userMessages: ['evet'] }), AYNA).ok)
})

Deno.test('typed phone still works with verifiedPhone set', () => {
  const r = validateLead(
    { name: 'Deniz Kaya', phone: '0533 111 22 33' },
    waCtx({
      userMessages: ['Adım Deniz Kaya, numaram 0533 111 22 33', 'evet'],
      previousAssistant: `Ad: Deniz Kaya, telefon: 0533 111 22 33. ${kvkkSentence(AYNA)} Onaylıyor musunuz?`,
    }),
    AYNA,
  )
  assert(r.ok)
  assertEquals(r.lead.phone, '+905331112233')
})
