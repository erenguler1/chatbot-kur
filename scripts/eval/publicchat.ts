// Public path (public-chat, anonymous widget endpoint): fresh session per message unless
// sessionId is given. Same result fields as ownerSend; `checks` is always null (public-chat
// sends no guard events). Bot A by default. Retries 429/5xx/timeouts a few times.
import { env, PUBLIC_FN, SUPABASE_URL } from './env.ts'
export type SendResult = {
  status: number; first: number; total: number; err: string; out: string; sources: string[]
  tokens: Record<string, number> | null; checks: { promise: boolean; verdict: string }[] | null
}
export async function publicSend(msg: string, botId = env.BOT_A, sessionId = `eval-${crypto.randomUUID()}`): Promise<SendResult & { sessionId: string }> {
  for (let attempt = 1; ; attempt++) {
    const t0 = performance.now()
    let status = 0, first = 0, out = '', err = '', sources: string[] = [], tokens: SendResult['tokens'] = null, retry = false
    try {
      const r = await fetch(`${SUPABASE_URL}/functions/v1/${PUBLIC_FN}`, { method: 'POST', headers: { apikey: env.ANON, Authorization: `Bearer ${env.ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ botId, sessionId, userMessage: msg }), signal: AbortSignal.timeout(90_000) })
      status = r.status
      const body = await r.text()
      if (r.headers.get('content-type')?.includes('text/event-stream')) {
        for (const line of body.split('\n')) {
          if (!line.startsWith('data: ')) continue
          const e = JSON.parse(line.slice(6))
          if (e.type === 'chunk') { if (!first) first = performance.now() - t0; out += e.text }
          if (e.type === 'done') { tokens = { input: e.input_tokens, output: e.output_tokens }; sources = e.sources ?? [] }
          if (e.type === 'error') err = e.message
        }
      } else { try { err = JSON.parse(body).error ?? body } catch { err = body } }
      retry = status === 429 || status >= 500
    } catch (e) { err = e instanceof Error ? e.name : String(e); retry = true }
    if (!retry || attempt >= 3) return { status, first: Math.round(first), total: Math.round(performance.now() - t0), err, out, sources, tokens, checks: null, sessionId }
    console.error(`  public-chat ${status || err}, retry ${attempt}`)
    await new Promise((r) => setTimeout(r, 10_000 * attempt))
  }
}
if (import.meta.main) console.log(JSON.stringify(await publicSend(Deno.args[0]), null, 1))
