import { assertEquals } from 'jsr:@std/assert@1'
import {
  carriedChunks,
  chunkIdsToStore,
  MAX_CARRIED_CHUNKS,
  recentContext,
  toolResultsToStore,
} from './carryover.ts'

const a = (ids: string[] | null, tools: unknown = null) => ({ role: 'assistant' as const, source_chunk_ids: ids, tool_results: tools })
const u = { role: 'user' as const, source_chunk_ids: null, tool_results: null }

Deno.test('recentContext: last 3 assistant replies, newest first, no duplicates', () => {
  // oldest first, as the turn holds history
  const history = [a(['old']), u, a(['p1', 'p2']), u, a(null), u, a(['p2', 'p3']), u]
  assertEquals(recentContext(history).chunkIds, ['p2', 'p3', 'p1'])
})

Deno.test('recentContext: replies older than the last 3 are not carried', () => {
  const history = [a(['x']), u, a([]), u, a(null), u, a(null), u]
  assertEquals(recentContext(history).chunkIds, [])
})

Deno.test('recentContext: tool results of the last 3 replies, oldest first, malformed rows skipped', () => {
  const history = [
    a(null, [{ name: 'randevu_zamani_kontrol_et', ok: true, message: 'İstenen zaman: 3 Kasım' }]),
    u,
    a(null, 'bozuk'),
    u,
    a(null, [{ name: 'randevu_zamani_kontrol_et', ok: false, message: 'Pazar kapalı' }, { name: 1 }]),
  ]
  assertEquals(recentContext(history).toolResults, [
    { name: 'randevu_zamani_kontrol_et', ok: true, message: 'İstenen zaman: 3 Kasım' },
    { name: 'randevu_zamani_kontrol_et', ok: false, message: 'Pazar kapalı' },
  ])
})

Deno.test('recentContext: rows without the new columns (old messages) carry nothing', () => {
  assertEquals(recentContext([{ role: 'assistant' }, { role: 'user' }]), { chunkIds: [], toolResults: [] })
})

Deno.test('carriedChunks: keeps the id order, drops chunks already in the new search, caps the count', () => {
  const loaded = ['c', 'a', 'b'].map((id) => ({ id, content: id, source_name: 'S' }))
  assertEquals(carriedChunks(['a', 'b', 'c', 'gone'], loaded, [{ id: 'b' }]).map((c) => c.id), ['a', 'c'])
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `k${i}`, content: '', source_name: null }))
  assertEquals(carriedChunks(many.map((c) => c.id), many, []).length, MAX_CARRIED_CHUNKS)
})

Deno.test('chunkIdsToStore: the new search chunks only; none on a no-match or refused reply', () => {
  const chunks = [{ id: 'n1' }, { id: 'n2' }]
  assertEquals(chunkIdsToStore(chunks, 'Latte 120 TL.', 'Bilmiyorum.', false), ['n1', 'n2'])
  assertEquals(chunkIdsToStore(chunks, 'Bilmiyorum.', 'Bilmiyorum.', false), null)
  assertEquals(chunkIdsToStore(chunks, 'x', 'Bilmiyorum.', true), null)
  assertEquals(chunkIdsToStore([], 'x', 'Bilmiyorum.', false), null)
})

Deno.test('toolResultsToStore: read-only check results only; request tools are not stored', () => {
  const calls = [
    { name: 'randevu_zamani_kontrol_et', ok: true, message: 'İstenen zaman: 3 Kasım 13:00–18:00' },
    { name: 'randevu_talebi_olustur', ok: true, message: 'iletildi', saved: 'appointment' as const },
    { name: 'iletisim_talebi_olustur', ok: false, message: 'Kaydedilmedi' },
  ]
  assertEquals(toolResultsToStore(calls), [{ name: 'randevu_zamani_kontrol_et', ok: true, message: 'İstenen zaman: 3 Kasım 13:00–18:00' }])
  assertEquals(toolResultsToStore(calls.slice(1)), null)
})
