import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { checkAppointmentTime, validateAppointment } from './appointments.ts'
import type { BusinessHours } from './hours.ts'
import { kvkkSentence, type LeadContext } from './leads.ts'

// Friday 30 October 2026, 14:05 Istanbul.
const NOW = new Date('2026-10-30T11:05:00Z')
const BUSINESS = 'Makas Kuaför'
const HOURS: BusinessHours = {
  days: [...Array(5).fill({ open: '09:00', close: '20:00' }), { open: '10:00', close: '18:00' }, null],
  note: null,
}

const input = { service: 'Saç kesimi', day: 'yarın', time: 'öğleden sonra', name: 'Ayşe Yılmaz', phone: '0532 123 45 67' }
const summary = `Özet: Saç kesimi, 31 Ekim 2026 Cumartesi, 13:00–18:00, Ayşe Yılmaz, 0532 123 45 67. ${kvkkSentence(BUSINESS)} Bu bir taleptir, salon sizi arayıp onaylayacak. Onaylıyor musunuz?`
const ctx = (over: Partial<LeadContext> = {}): LeadContext => ({
  userMessages: ['Yarın öğleden sonra saç kesimi için randevu istiyorum', 'Adım Ayşe Yılmaz, 0532 123 45 67', 'Evet'],
  currentMessage: 'Evet',
  previousAssistant: summary,
  ...over,
})

Deno.test('checkAppointmentTime: real date, nothing saved', () => {
  const r = checkAppointmentTime({ day: 'yarın', time: 'öğleden sonra' }, NOW, HOURS)
  assert(r.ok && !r.saved)
  assertStringIncludes(r.message, '31 Ekim 2026 Cumartesi, 13:00–18:00')
  assertStringIncludes(r.message, 'henüz hiçbir şey kaydedilmedi')
  const sunday = checkAppointmentTime({ day: 'pazar', time: '14:00' }, NOW, HOURS)
  assert(!sunday.ok)
  assertStringIncludes(sunday.message, 'kapalı')
  const noted = checkAppointmentTime({ day: 'yarın', time: '14:00' }, NOW, { ...HOURS, note: '31 Ekim kapalıyız' })
  assertStringIncludes(noted.message, '31 Ekim kapalıyız')
})

Deno.test('validateAppointment: the real range is stored (Istanbul → UTC)', () => {
  const r = validateAppointment(input, ctx(), BUSINESS, NOW, HOURS)
  assert(r.ok)
  assertEquals(r.row, {
    kind: 'appointment',
    name: 'Ayşe Yılmaz',
    phone: '+905321234567',
    email: null,
    service: 'Saç kesimi',
    preferred_start: '2026-10-31T10:00:00.000Z',
    preferred_end: '2026-10-31T15:00:00.000Z',
    note: null,
  })
})

Deno.test('validateAppointment: same checks as contact requests', () => {
  // Summary without the KVKK sentence.
  assert(!validateAppointment(input, ctx({ previousAssistant: summary.replace(kvkkSentence(BUSINESS), '') }), BUSINESS, NOW, HOURS).ok)
  // No explicit yes.
  assert(!validateAppointment(input, ctx({ currentMessage: 'Hayır, pazartesi olsun' }), BUSINESS, NOW, HOURS).ok)
  // Phone only in a document, not in the customer's messages (injection).
  const injected = validateAppointment({ ...input, phone: '0555 999 88 77' }, ctx(), BUSINESS, NOW, HOURS)
  assert(!injected.ok)
  assertStringIncludes(injected.reason, 'müşterinin mesajlarında yok')
  // Phone required, service required.
  assert(!validateAppointment({ ...input, phone: '' }, ctx(), BUSINESS, NOW, HOURS).ok)
  assert(!validateAppointment({ ...input, service: ' ' }, ctx(), BUSINESS, NOW, HOURS).ok)
})

Deno.test('validateAppointment: the summary must have shown the real date; closed day is refused', () => {
  const noDate = validateAppointment(input, ctx({ previousAssistant: summary.replace('31 Ekim 2026 Cumartesi', 'yarın') }), BUSINESS, NOW, HOURS)
  assert(!noDate.ok)
  assertStringIncludes(noDate.reason, 'randevu_zamani_kontrol_et')
  const closed = validateAppointment({ ...input, day: 'pazar' }, ctx(), BUSINESS, NOW, HOURS)
  assert(!closed.ok)
  assertStringIncludes(closed.reason, 'kapalı')
})

Deno.test('validateAppointment: WhatsApp marker with the verified number and the date in the summary', () => {
  const waSummary = `Özet: Saç kesimi, 31 Ekim 2026 Cumartesi, 13:00–18:00, Ayşe Yılmaz, telefon: bu WhatsApp numarası (…67). ${kvkkSentence(BUSINESS)} Onaylıyor musunuz?`
  const waCtx = ctx({
    userMessages: ['Yarın öğleden sonra saç kesimi için randevu istiyorum', 'Adım Ayşe Yılmaz', 'Evet'],
    previousAssistant: waSummary,
    verifiedPhone: '+905321234567',
  })
  const r = validateAppointment({ ...input, phone: 'WHATSAPP' }, waCtx, BUSINESS, NOW, HOURS)
  assert(r.ok)
  assertEquals(r.row.phone, '+905321234567')
  assert(!validateAppointment({ ...input, phone: 'WHATSAPP' }, { ...waCtx, verifiedPhone: undefined }, BUSINESS, NOW, HOURS).ok)
})
