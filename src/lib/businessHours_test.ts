import { assertEquals } from 'jsr:@std/assert@1'
import { draftFromHours, hoursError, hoursFromDraft } from './businessHours.ts'

Deno.test('business hours draft: round trip, closed days keep no times, empty → null', () => {
  const hours = { days: [{ open: '09:00', close: '20:00' }, null, null, null, null, { open: '10:00', close: '18:00' }, null], note: 'Bayramda kapalı' }
  assertEquals(hoursFromDraft(draftFromHours(hours)), hours)
  assertEquals(hoursFromDraft(draftFromHours(null)), null)
  assertEquals(hoursFromDraft({ ...draftFromHours(null), note: '  ' }), null)
})

Deno.test('business hours draft: same open and close is an error', () => {
  const d = draftFromHours(null)
  d.days[2] = { open: true, from: '09:00', to: '09:00' }
  assertEquals(hoursError(d), 'Çarşamba: açılış ve kapanış saatini gir (aynı olamaz).')
  d.days[2].to = '02:00' // after midnight is fine
  assertEquals(hoursError(d), '')
})
