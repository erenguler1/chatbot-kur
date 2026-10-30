import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { type BusinessHours, hoursSection, openStatus, parseBusinessHours, resolveDay, resolveSlot, toInstant } from './hours.ts'

// Friday 30 October 2026, 14:05 in Istanbul (UTC+3).
const NOW = new Date('2026-10-30T11:05:00Z')

const SALON: BusinessHours = {
  days: [
    { open: '09:00', close: '20:00' },
    { open: '09:00', close: '20:00' },
    { open: '09:00', close: '20:00' },
    { open: '09:00', close: '20:00' },
    { open: '09:00', close: '20:00' },
    { open: '10:00', close: '18:00' },
    null,
  ],
  note: null,
}

const BAR: BusinessHours = { days: Array(7).fill({ open: '18:00', close: '02:00' }), note: null }

const iso = (d: Date) => d.toISOString()

Deno.test('parseBusinessHours: valid, unset and malformed', () => {
  assertEquals(parseBusinessHours({ days: SALON.days, note: '  29 Ekim  kapalıyız ' })?.note, '29 Ekim kapalıyız')
  assertEquals(parseBusinessHours(null), null)
  assertEquals(parseBusinessHours({ days: Array(7).fill(null), note: '' }), null)
  assertEquals(parseBusinessHours({ days: SALON.days.slice(0, 6) }), null)
  assertEquals(parseBusinessHours({ days: [{ open: '9', close: '20:00' }, ...SALON.days.slice(1)] }), null)
  assertEquals(parseBusinessHours({ days: [{ open: '09:00', close: '09:00' }, ...SALON.days.slice(1)] }), null)
})

Deno.test('toInstant: Istanbul local time to UTC, minutes past midnight roll over', () => {
  assertEquals(iso(toInstant({ y: 2026, m: 10, d: 31 }, 13 * 60)), '2026-10-31T10:00:00.000Z')
  assertEquals(iso(toInstant({ y: 2026, m: 10, d: 31 }, 25 * 60)), '2026-10-31T22:00:00.000Z')
})

Deno.test('resolveDay: relative words, weekdays, dates', () => {
  const day = (t: string) => {
    const r = resolveDay(t, NOW)
    return r.ok ? `${r.date.d}.${r.date.m}.${r.date.y}` : 'x'
  }
  assertEquals(day('bugün'), '30.10.2026')
  assertEquals(day('Yarın'), '31.10.2026')
  assertEquals(day('yarından sonra'), '1.11.2026')
  assertEquals(day('cumartesi'), '31.10.2026')
  assertEquals(day('Cuma'), '30.10.2026') // today
  assertEquals(day('pazartesiye'), '2.11.2026')
  assertEquals(day('salı günü'), '3.11.2026')
  assertEquals(day('haftaya cumartesi'), '7.11.2026')
  assertEquals(day('5 Kasım'), '5.11.2026')
  assertEquals(day('5 kasimda'), '5.11.2026')
  assertEquals(day('12.11'), '12.11.2026')
  assertEquals(day('3 Ocak'), '3.1.2027') // past this year → next year
  assertEquals(day('hafta sonu'), 'x')
  assertEquals(day('bir ara'), 'x')
})

Deno.test('resolveSlot: "yarın öğleden sonra" → real range on Saturday hours', () => {
  const r = resolveSlot('yarın', 'öğleden sonra', NOW, SALON)
  assert(r.ok)
  assertEquals(r.text, '31 Ekim 2026 Cumartesi, 13:00–18:00')
  assertEquals(r.dateKey, '31 ekim')
  assertEquals(iso(r.startAt), '2026-10-31T10:00:00.000Z')
  assertEquals(iso(r.endAt), '2026-10-31T15:00:00.000Z')
  assert(r.hoursChecked)
})

Deno.test('resolveSlot: clock times, ranges, before/after', () => {
  const text = (d: string, t: string) => {
    const r = resolveSlot(d, t, NOW, SALON)
    return r.ok ? r.text.split(', ')[1] : r.reason
  }
  assertEquals(text('pazartesi', '14:30'), '14:30')
  assertEquals(text('pazartesi', 'saat 3'), '15:00')
  assertEquals(text('pazartesi', 'sabah 9'), '09:00')
  assertEquals(text('pazartesi', '14-16 arası'), '14:00–16:00')
  assertEquals(text('pazartesi', "15'ten sonra"), '15:00–20:00')
  assertEquals(text('pazartesi', "11'den önce"), '09:00–11:00')
  assertEquals(text('pazartesi', 'akşam'), '17:00–20:00') // clipped to closing
  assertEquals(text('pazartesi', 'fark etmez'), '09:00–20:00')
})

Deno.test('resolveSlot: closed day, outside hours, past, unclear', () => {
  const sunday = resolveSlot('pazar', 'öğleden sonra', NOW, SALON)
  assert(!sunday.ok)
  assertStringIncludes(sunday.reason, '1 Kasım 2026 Pazar günü kapalı')
  const early = resolveSlot('cumartesi', 'sabah 9', NOW, SALON)
  assert(!early.ok)
  assertStringIncludes(early.reason, '10:00–18:00')
  const past = resolveSlot('bugün', 'sabah', NOW, SALON)
  assert(!past.ok)
  assertStringIncludes(past.reason, 'geçti')
  const later = resolveSlot('bugün', 'öğleden sonra', NOW, SALON)
  assert(later.ok)
  assertEquals(later.text, '30 Ekim 2026 Cuma, 14:15–18:00') // starts after now
  assert(!resolveSlot('yarın', 'bilmiyorum', NOW, SALON).ok)
  assert(!resolveSlot('29 Ekim', '14:00', NOW, SALON).ok)
})

Deno.test('resolveSlot: no hours set → no hours check, still a real date', () => {
  const r = resolveSlot('yarın', 'sabah 9', NOW, null)
  assert(r.ok)
  assertEquals(r.text, '31 Ekim 2026 Cumartesi, 09:00')
  assertEquals(r.hoursChecked, false)
})

Deno.test('resolveSlot + openStatus: hours past midnight', () => {
  const r = resolveSlot('cumartesi', '01:00', NOW, BAR)
  assert(r.ok)
  assertEquals(iso(r.startAt), '2026-10-31T22:00:00.000Z') // Sunday 01:00
  const lateNight = openStatus(BAR, new Date('2026-10-30T22:30:00Z')) // Sat 01:30
  assert(lateNight.open)
  const afternoon = openStatus(BAR, NOW)
  assert(!afternoon.open && afternoon.next?.at === 18 * 60)
})

Deno.test('openStatus + hoursSection: open now, closed Sunday, note', () => {
  const s = hoursSection({ ...SALON, note: '29 Ekim Cumhuriyet Bayramı kapalıyız' }, NOW, 'bilmediğini söyle.')
  assertStringIncludes(s, 'Şu an: 30 Ekim 2026 Cuma, saat 14:05')
  assertStringIncludes(s, '- 31 Ekim Cumartesi (yarın): 10:00–18:00')
  assertStringIncludes(s, '- 1 Kasım Pazar: kapalı')
  assertStringIncludes(s, "Şu an: AÇIK (bugün 20:00'de kapanıyor)")
  assertStringIncludes(s, 'Cumhuriyet Bayramı')
  const saturdayNight = hoursSection(SALON, new Date('2026-10-31T16:00:00Z'), 'x') // Sat 19:00
  assertStringIncludes(saturdayNight, 'KAPALI (sonraki açılış: 2 Kasım Pazartesi 09:00)')
  const unset = hoursSection(null, NOW, 'kural 4.')
  assertStringIncludes(unset, 'panelde tanımlamadı')
  assert(!unset.includes('AÇIK'))
})
