// Owner path (chat): fresh conversation per message, returns reply + guard verdicts + timing.
import { CHAT_FN, env, ownerToken, SUPABASE_URL } from './env.ts'
const tok = await ownerToken()
export async function ownerSend(msg: string) {
  const [conv] = await (await fetch(`${SUPABASE_URL}/rest/v1/conversations`, { method: 'POST', headers: { apikey: env.ANON, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify({ bot_id: env.BOT_A, user_id: env.UID_A, title: 'guard test' }) })).json()
  const t0 = performance.now()
  const r = await fetch(`${SUPABASE_URL}/functions/v1/${CHAT_FN}`, { method: 'POST', headers: { apikey: env.ANON, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ botId: env.BOT_A, conversationId: conv.id, userMessage: msg }) })
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  let tokens: Record<string, number> | null = null
  let buf = '', out = '', first = 0, checks: { promise: boolean; verdict: string }[] | null = null, err = ''
  for (;;) {
    const { value, done } = await reader.read(); if (done) break
    buf += value
    let k; while ((k = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, k); buf = buf.slice(k + 2)
      if (!ev.startsWith('data: ')) continue
      const e = JSON.parse(ev.slice(6))
      if (e.type === 'chunk') { if (!first) first = performance.now() - t0; out += e.text }
      if (e.type === 'guard') checks = e.checks
      if (e.type === 'done') tokens = { input: e.input_tokens, output: e.output_tokens, thinking: e.thinking_tokens ?? 0 }
      if (e.type === 'error') err = e.message }
  }
  return { tokens, status: r.status, first: Math.round(first), total: Math.round(performance.now() - t0), checks, err, out }
}
if (import.meta.main) console.log(JSON.stringify(await ownerSend(Deno.args[0]), null, 1))
