import { assertEquals } from 'jsr:@std/assert@1'
import type Anthropic from 'npm:@anthropic-ai/sdk'
import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { prepareTurn, runPreparedTurn, type TurnInput } from './turn.ts'
import { HISTORY_COLUMNS } from './carryover.ts'

// Each query is recorded as [table, ...method calls]; `respond` answers it.
type Call = [string, ...unknown[]]
type Query = { table: string; calls: Call[] }
type Respond = (q: Query) => unknown

function fakeSupabase(respond: Respond) {
  const queries: Query[] = []
  const client = {
    from(table: string) {
      const q: Query = { table, calls: [] }
      queries.push(q)
      const builder: Record<string, unknown> = new Proxy({}, {
        get(_, prop: string) {
          if (prop === 'then') {
            return (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
              Promise.resolve(respond(q)).then(ok, fail)
          }
          return (...args: unknown[]) => {
            q.calls.push([prop, ...args])
            return builder
          }
        },
      })
      return builder
    },
  }
  return { client: client as unknown as SupabaseClient, queries }
}

const BOT = {
  id: 'bot-1',
  name: 'Test Kafe',
  business_type: 'cafe_restaurant',
  tone: 'friendly',
  status: 'active',
  no_match_message: 'Bunu bilmiyorum.',
  lead_capture_enabled: true,
  appointment_capture_enabled: false,
  business_hours: null,
  contact_phone: null,
  contact_email: null,
  contact_address: null,
  contact_whatsapp: null,
}

interface World {
  bot?: unknown
  qaError?: unknown
  recentCount?: number
  conversation?: { id: string; title: string; updated_at: string } | null
  history?: Array<{ role: string; content: string; source_chunk_ids?: string[] | null; tool_results?: unknown }> // newest first, as queried
  // documents rows for the carried-chunk lookup (carryover.ts)
  carried?: Array<{ id: string; content: string; source_name: string | null }>
}

function world(w: World): Respond {
  return (q) => {
    const op = q.calls[0]?.[0]
    if (q.table === 'bots') return { data: 'bot' in w ? w.bot : BOT, error: null }
    if (q.table === 'qa_pairs') return { data: [], error: w.qaError ?? null }
    if (q.table === 'documents' && q.calls[0][1] === 'id, content, source_name') return { data: w.carried ?? [], error: null }
    if (q.table === 'documents') return { data: [], error: null }
    if (q.table === 'leads') return { data: [], error: null }
    if (q.table === 'conversations' && op === 'select') return { data: w.conversation ?? null, error: null }
    if (q.table === 'conversations' && op === 'insert') {
      return { data: { id: 'conv-new', title: 'Yeni sohbet', updated_at: 'x' }, error: null }
    }
    if (q.table === 'messages' && op === 'select' && q.calls[0][1] === HISTORY_COLUMNS) {
      return { data: w.history ?? [], error: null }
    }
    if (q.table === 'messages' && op === 'select') return { count: w.recentCount ?? 0, error: null }
    return { data: null, error: null }
  }
}

const anthropic = {} as Anthropic

const web = (message: string): TurnInput => ({
  botId: 'bot-1',
  target: { kind: 'session', sessionId: 'session-12345' },
  userMessages: [message],
  storeUserMessages: true,
})

Deno.test('web turn, new conversation: same queries in the same order as public-chat', async () => {
  const { client, queries } = fakeSupabase(world({}))
  const r = await prepareTurn(client, anthropic, web('Merhaba'))
  assertEquals(r.ok, true)
  assertEquals(queries.map((q) => q.table), [
    'bots', 'qa_pairs', 'messages', 'documents', 'conversations', 'conversations', 'leads', 'messages', 'messages', 'conversations',
  ])
  assertEquals(queries[0].calls, [['select', '*'], ['eq', 'id', 'bot-1'], ['is', 'deleted_at', null], ['maybeSingle']])
  assertEquals(queries[2].calls.slice(0, 3), [
    ['select', 'id, conversations!inner(session_id)', { count: 'exact', head: true }],
    ['eq', 'conversations.session_id', 'session-12345'],
    ['eq', 'role', 'user'],
  ])
  assertEquals(queries[4].calls, [
    ['select', 'id, title, updated_at'],
    ['eq', 'bot_id', 'bot-1'],
    ['eq', 'session_id', 'session-12345'],
    ['is', 'deleted_at', null],
    ['order', 'updated_at', { ascending: false }],
    ['limit', 1],
    ['maybeSingle'],
  ])
  assertEquals(queries[5].calls[0], ['insert', { bot_id: 'bot-1', session_id: 'session-12345', user_id: null, title: 'Yeni sohbet' }])
  assertEquals(queries[7].calls, [
    ['select', HISTORY_COLUMNS],
    ['eq', 'conversation_id', 'conv-new'],
    ['order', 'created_at', { ascending: false }],
    ['limit', 20],
  ])
  assertEquals(queries[8].calls, [['insert', { conversation_id: 'conv-new', role: 'user', content: 'Merhaba' }]])
  assertEquals(queries[9].calls, [['update', { title: 'Merhaba' }], ['eq', 'id', 'conv-new']])
  if (!r.ok) return
  assertEquals(r.turn.claudeMessages, [{ role: 'user', content: 'Merhaba' }])
  assertEquals(r.turn.leadContext, { userMessages: ['Merhaba'], currentMessage: 'Merhaba', previousAssistant: null })
})

Deno.test('web turn, earlier history: no title update, history oldest first', async () => {
  const { client, queries } = fakeSupabase(world({
    conversation: { id: 'conv-1', title: 'Menü', updated_at: 'x' },
    history: [{ role: 'assistant', content: 'Buyrun' }, { role: 'user', content: 'Selam' }],
  }))
  const r = await prepareTurn(client, anthropic, web('Latte kaç TL?'))
  assertEquals(queries.map((q) => q.table), ['bots', 'qa_pairs', 'messages', 'documents', 'conversations', 'leads', 'messages', 'messages'])
  if (!r.ok) throw new Error('not ok')
  assertEquals(r.turn.conversationId, 'conv-1')
  assertEquals(r.turn.claudeMessages, [
    { role: 'user', content: 'Selam' },
    { role: 'assistant', content: 'Buyrun' },
    { role: 'user', content: 'Latte kaç TL?' },
  ])
  assertEquals(r.turn.leadContext.userMessages, ['Selam', 'Latte kaç TL?'])
  assertEquals(r.turn.leadContext.previousAssistant, 'Buyrun')
})

Deno.test('existing conversation: no lookup, pending messages excluded and not stored, joined as one turn', async () => {
  const { client, queries } = fakeSupabase(world({}))
  const r = await prepareTurn(client, anthropic, {
    botId: 'bot-1',
    target: { kind: 'existing', conversationId: 'conv-wa', sessionId: 'wa-session', excludeMessageIds: ['m1', 'm2'] },
    userMessages: ['Merhaba', 'Saat kaçta açıksınız?'],
    storeUserMessages: false,
  })
  assertEquals(queries.map((q) => q.table), ['bots', 'qa_pairs', 'messages', 'documents', 'leads', 'messages', 'conversations'])
  assertEquals(queries[2].calls[1], ['eq', 'conversations.session_id', 'wa-session'])
  assertEquals(queries[5].calls, [
    ['select', HISTORY_COLUMNS],
    ['eq', 'conversation_id', 'conv-wa'],
    ['not', 'id', 'in', '(m1,m2)'],
    ['order', 'created_at', { ascending: false }],
    ['limit', 20],
  ])
  // Title only while the conversation still has the default one.
  assertEquals(queries[6].calls, [
    ['update', { title: 'Merhaba\nSaat kaçta açıksınız?' }],
    ['eq', 'id', 'conv-wa'],
    ['eq', 'title', 'Yeni sohbet'],
  ])
  if (!r.ok) throw new Error('not ok')
  assertEquals(r.turn.userText, 'Merhaba\nSaat kaçta açıksınız?')
  assertEquals(r.turn.claudeMessages, [{ role: 'user', content: 'Merhaba\nSaat kaçta açıksınız?' }])
  assertEquals(r.turn.leadContext.userMessages, ['Merhaba', 'Saat kaçta açıksınız?'])
  assertEquals(r.turn.leadContext.currentMessage, 'Merhaba\nSaat kaçta açıksınız?')
})

Deno.test('errors: missing bot, paused bot, rate limit, server failure', async () => {
  const run = (w: World) => prepareTurn(fakeSupabase(world(w)).client, anthropic, web('x'))
  assertEquals(await run({ bot: null }), { ok: false, error: { kind: 'not_found' } })
  assertEquals(await run({ bot: { ...BOT, status: 'paused' } }), { ok: false, error: { kind: 'inactive' } })
  assertEquals(await run({ recentCount: 30 }), { ok: false, error: { kind: 'rate_limited' } })
  assertEquals((await run({ recentCount: 29 })).ok, true)
  assertEquals(await run({ qaError: 'boom' }), { ok: false, error: { kind: 'server', where: 'qa_pairs', detail: 'boom' } })
})

// Bot turns from a scripted fake (one streamed text per request).
function fakeAnthropic(text: string) {
  return {
    messages: {
      stream() {
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'content_block_delta', delta: { type: 'text_delta', text } }
          },
          finalMessage: () =>
            Promise.resolve({
              content: [{ type: 'text', text }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 10, output_tokens: 2, output_tokens_details: { thinking_tokens: 0 } },
            }),
        }
      },
    },
  } as unknown as Anthropic
}

// (A no-match reply would call Voyage through recordUnanswered: not tested here.)
Deno.test('run: streamed reply, then assistant message and updated_at, in that order', async () => {
  const { client, queries } = fakeSupabase(world({}))
  const prepared = await prepareTurn(client, fakeAnthropic('Otopark var.'), web('Otopark var mı?'))
  if (!prepared.ok) throw new Error('not ok')
  const before = queries.length
  const chunks: string[] = []
  const r = await runPreparedTurn(prepared.turn, (t) => chunks.push(t))
  assertEquals(chunks, ['Otopark var.'])
  assertEquals(r, {
    ok: true,
    outcome: { content: 'Otopark var.', sources: [], inputTokens: 10, outputTokens: 2, conversationId: 'conv-new' },
  })
  const after = queries.slice(before)
  assertEquals(after[0].calls, [[
    'insert',
    { conversation_id: 'conv-new', role: 'assistant', content: 'Otopark var.', input_tokens: 10, output_tokens: 2, sources: null, source_chunk_ids: null, tool_results: null },
  ]])
  assertEquals(after.map((q) => q.table), ['messages', 'conversations'])
  assertEquals(after[1].calls[0][0], 'update')
  assertEquals(after[1].calls[1], ['eq', 'id', 'conv-new'])
})

Deno.test('run: empty reply is a server error at "reply" and nothing is stored', async () => {
  const { client, queries } = fakeSupabase(world({}))
  const prepared = await prepareTurn(client, fakeAnthropic(''), web('selam'))
  if (!prepared.ok) throw new Error('not ok')
  const before = queries.length
  const r = await runPreparedTurn(prepared.turn, () => {})
  assertEquals(r, { ok: false, error: { kind: 'server', where: 'reply', detail: 'empty reply' } })
  assertEquals(queries.length, before)
})

Deno.test('carryover: last replies\' chunks and check results reach the prompt; sources include them; only new ids stored', async () => {
  const { client, queries } = fakeSupabase(world({
    conversation: { id: 'conv-1', title: 'Fiyat', updated_at: 'x' },
    history: [
      { role: 'assistant', content: 'Uygun.', source_chunk_ids: null, tool_results: [{ name: 'randevu_zamani_kontrol_et', ok: true, message: 'İstenen zaman: 3 Kasım 13:00–18:00' }] },
      { role: 'user', content: 'Yarın öğleden sonra?' },
      { role: 'assistant', content: 'Latte 120 TL.', source_chunk_ids: ['c-latte'], tool_results: null },
      { role: 'user', content: 'Latte kaç TL?' },
    ],
    carried: [{ id: 'c-latte', content: 'Latte 120 TL', source_name: 'Menü' }],
  }))
  const prepared = await prepareTurn(client, fakeAnthropic('Evet, 120 TL.'), web('Emin misin?'))
  if (!prepared.ok) throw new Error('not ok')
  const lookup = queries.find((q) => q.table === 'documents' && q.calls[0][1] === 'id, content, source_name')
  assertEquals(lookup?.calls.slice(1), [['eq', 'bot_id', 'bot-1'], ['is', 'deleted_at', null], ['in', 'id', ['c-latte']]])
  const prompt = prepared.turn.systemPrompt
  assertEquals(prompt.includes('<belge kaynak="Menü">\nLatte 120 TL\n</belge>'), true)
  assertEquals(prompt.includes('randevu_zamani_kontrol_et (uygun): İstenen zaman: 3 Kasım 13:00–18:00'), true)
  const before = queries.length
  const r = await runPreparedTurn(prepared.turn, () => {})
  if (!r.ok) throw new Error('not ok')
  assertEquals(r.outcome.sources, ['Menü'])
  const insert = queries[before].calls[0][1] as Record<string, unknown>
  assertEquals([insert.sources, insert.source_chunk_ids, insert.tool_results], [['Menü'], null, null])
})

Deno.test('carryover: first message makes no carried-chunk lookup', async () => {
  const { client, queries } = fakeSupabase(world({}))
  await prepareTurn(client, anthropic, web('Merhaba'))
  assertEquals(queries.some((q) => q.table === 'documents' && q.calls[0][1] === 'id, content, source_name'), false)
})
