// Owner path (chat): fresh conversation per message, returns reply + guard verdicts,
// tool calls and timing. Bot A by default; any bot owned by test user A.
import { CHAT_FN, env, ownerToken, SUPABASE_URL } from './env.ts'
const tok = await ownerToken()
export async function ownerSend(msg: string, botId = env.BOT_A, conversationId?: string) {
  const conv = conversationId ? { id: conversationId } : (await (await fetch(`${SUPABASE_URL}/rest/v1/conversations`, { method: 'POST', headers: { apikey: env.ANON, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify({ bot_id: botId, user_id: env.UID_A, title: 'guard test' }) })).json())[0]
  const t0 = performance.now()
  const r = await fetch(`${SUPABASE_URL}/functions/v1/${CHAT_FN}`, { method: 'POST', headers: { apikey: env.ANON, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ botId, conversationId: conv.id, userMessage: msg }) })
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  let tokens: Record<string, number> | null = null
  let buf = '', out = '', first = 0, checks: { promise: boolean; verdict: string }[] | null = null, err = '', sources: string[] = []
  let toolCalls: { name: string; ok: boolean; saved?: string }[] = []
  for (;;) {
    const { value, done } = await reader.read(); if (done) break
    buf += value
    let k; while ((k = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, k); buf = buf.slice(k + 2)
      if (!ev.startsWith('data: ')) continue
      const e = JSON.parse(ev.slice(6))
      if (e.type === 'chunk') { if (!first) first = performance.now() - t0; out += e.text }
      if (e.type === 'guard') checks = e.checks
      if (e.type === 'done') { tokens = { input: e.input_tokens, output: e.output_tokens, thinking: e.thinking_tokens ?? 0 }; toolCalls = e.tool_calls ?? []; sources = e.sources ?? [] }
      if (e.type === 'error') err = e.message }
  }
  return { tokens, status: r.status, first: Math.round(first), total: Math.round(performance.now() - t0), checks, err, out, toolCalls, sources, conversationId: conv.id as string }
}
if (import.meta.main) console.log(JSON.stringify(await ownerSend(Deno.args[0]), null, 1))
