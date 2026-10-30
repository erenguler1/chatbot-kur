import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { botTools, toolRunner } from './tools.ts'
import { saveLead } from './leads.ts'

const names = (bot: { lead_capture_enabled: boolean; appointment_capture_enabled: boolean }) =>
  botTools({ name: 'X', ...bot }).map((t) => t.name)

Deno.test('botTools: each switch adds only its own tools', () => {
  assertEquals(names({ lead_capture_enabled: false, appointment_capture_enabled: false }), [])
  assertEquals(names({ lead_capture_enabled: true, appointment_capture_enabled: false }), ['iletisim_talebi_olustur'])
  assertEquals(names({ lead_capture_enabled: false, appointment_capture_enabled: true }), ['randevu_zamani_kontrol_et', 'randevu_talebi_olustur'])
})

// Minimal stand-in for the count query and the insert.
function fakeClient(existing: number) {
  const inserted: unknown[] = []
  const client = {
    from: () => ({
      select: () => ({ eq: () => Promise.resolve({ count: existing, error: null }) }),
      insert: (row: unknown) => (inserted.push(row), Promise.resolve({ error: null })),
    }),
  }
  return { client: client as unknown as Parameters<typeof saveLead>[0], inserted }
}

Deno.test('saveLead: one limit for contact + appointment requests per conversation', async () => {
  const ok = fakeClient(2)
  const r = await saveLead(ok.client, 'c1', { kind: 'appointment', name: 'A' }, 'kaydedildi')
  assertEquals([r.ok, r.saved, ok.inserted.length], [true, 'appointment', 1])
  const full = fakeClient(3)
  const refused = await saveLead(full.client, 'c1', { kind: 'contact', name: 'A' }, 'kaydedildi')
  assert(!refused.ok)
  assertStringIncludes(refused.message, 'iletişim ve randevu talepleri birlikte sayılır')
  assertEquals(full.inserted.length, 0)
})

Deno.test('toolRunner: a tool of a switched-off feature does not run', async () => {
  const { client, inserted } = fakeClient(0)
  const ctx = { userMessages: [], currentMessage: '', previousAssistant: null }
  const run = toolRunner(client as never, { name: 'X', lead_capture_enabled: true, appointment_capture_enabled: false }, 'b', 'c', ctx, new Date(), null)
  const r = await run('randevu_talebi_olustur', {})
  assertEquals([r.ok, r.message, inserted.length], [false, 'Bilinmeyen araç', 0])
})
