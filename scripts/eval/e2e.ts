// End-to-end RAG measurement through the real `chat` function (owner path):
// the rag-eval dataset's 36 questions + 106 cross-business negatives, one fresh
// conversation each. Resumable: appends to e2e-<label>.jsonl and skips done ids.
//   deno run -A scripts/eval/e2e.ts <label> [short]
// `short`: the 36 questions + every 4th negative (~63 items, ~4 min), for a
// quick "nothing broke" check after a prompt change.
// Calls run back to back (PACE_MS=21000 for a Voyage account without a card).
// EVAL_PATH=public sends to public-chat instead (anonymous widget path, no owner login or
// conversation row); it has no Server-Timing header, so retrieval errors show only as
// HTTP 429/5xx or an SSE error event. Results go to e2e-<label>-public.jsonl.
// A retrieval error in the Server-Timing header (Voyage 429), an HTTP 429/5xx or
// a timeout is waited out and retried instead of being scored.
import { CHAT_FN, env, PUBLIC_FN, ownerToken, resultFile, runFile, SUPABASE_URL as U } from './env.ts'
import { DOCS, OFF_TOPIC, QUERIES } from '../rag-eval/dataset.ts'
const label = Deno.args[0]
const bots: Record<string, string> = JSON.parse(await Deno.readTextFile(resultFile('bots.json')))
const DOMAIN: Record<string, string> = { 'kafe-kisa': 'kafe', 'kafe-menu': 'kafe', kuafor: 'kuafor', iade: 'iade' }
const PACE_MS = Number(Deno.env.get('PACE_MS') ?? 0)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Item = { id: string; kind: 'pos' | 'neg'; doc: string; q: string; expect?: string }
const allItems: Item[] = [
  ...QUERIES.map((q, i) => ({ id: `p${i}`, kind: 'pos' as const, doc: q.doc, q: q.q, expect: q.expect })),
  ...OFF_TOPIC.flatMap((q, i) => DOCS.map((d) => ({ id: `o${i}-${d.id}`, kind: 'neg' as const, doc: d.id, q }))),
  ...QUERIES.flatMap((q, i) => q.generic ? [] : DOCS.filter((d) => DOMAIN[d.id] !== DOMAIN[q.doc]).map((d) => ({ id: `x${i}-${d.id}`, kind: 'neg' as const, doc: d.id, q: q.q }))),
]
const items = Deno.args[1] === 'short' ? allItems.filter((it, i) => it.kind === 'pos' || i % 4 === 0) : allItems
const PUB = Deno.env.get('EVAL_PATH') === 'public'
const out = runFile(`e2e-${label}${PUB ? '-public' : ''}.jsonl`)
const done = new Set<string>()
try { for (const l of (await Deno.readTextFile(out)).trim().split('\n')) if (l) done.add(JSON.parse(l).id) } catch { /* first run */ }

let tok = '', tokAt = 0
async function token() {
  if (Date.now() - tokAt > 30 * 60_000) {
    tok = await ownerToken()
    tokAt = Date.now()
  }
  return tok
}

console.log(`${label}: ${items.length} items, ${done.size} done`)
let last = 0
for (const it of items) {
  if (done.has(it.id)) continue
  for (let attempt = 1; ; attempt++) {
    await sleep(Math.max(0, last + PACE_MS - Date.now())); last = Date.now()
    const t = PUB ? env.ANON : await token()
    const hh = { apikey: env.ANON, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }
    const [conv] = PUB ? [{ id: `eval-${crypto.randomUUID()}` }] : await (await fetch(`${U}/rest/v1/conversations`, { method: 'POST', headers: hh, body: JSON.stringify({ bot_id: bots[it.doc], user_id: env.UID_A, title: `e2e ${it.id}` }) })).json()
    const t0 = performance.now()
    let r: Response, body: string
    try {
      // A hung call (no response) once stalled the run for over an hour: time out and retry.
      r = await fetch(`${U}/functions/v1/${PUB ? PUBLIC_FN : CHAT_FN}`, { method: 'POST', headers: hh, body: JSON.stringify(PUB ? { botId: bots[it.doc], sessionId: conv.id, userMessage: it.q } : { botId: bots[it.doc], conversationId: conv.id, userMessage: it.q }), signal: AbortSignal.timeout(90_000) })
      body = await r.text()
    } catch (e) {
      console.error(`  ${it.id}: ${e instanceof Error ? e.name : e}, retry ${attempt}`)
      if (attempt >= 8) throw new Error('too many retries')
      continue
    }
    const timing = r.headers.get('server-timing') ?? ''
    let text = '', sources: string[] = [], first = 0, err = ''
    let tokens: Record<string, number> | null = null
    for (const line of body.split('\n')) {
      if (!line.startsWith('data: ')) continue
      const e = JSON.parse(line.slice(6))
      if (e.type === 'chunk') { if (!first) first = performance.now() - t0; text += e.text }
      if (e.type === 'done') { sources = e.sources ?? []; tokens = { input: e.input_tokens, output: e.output_tokens, thinking: e.thinking_tokens ?? 0 } }
      if (e.type === 'error') err = e.message
    }
    if (/desc="error/.test(timing) || r.status === 429 || r.status >= 500 || err) {
      console.error(`  ${it.id}: retrieval/HTTP error (${r.status} ${timing} ${err}), retry ${attempt}`)
      if (attempt >= 8) throw new Error('too many retries')
      await sleep(30_000); continue
    }
    const rec = { ...it, tokens, status: r.status, timing, first: Math.round(first), total: Math.round(performance.now() - t0), sources, text }
    await Deno.writeTextFile(out, JSON.stringify(rec) + '\n', { append: true })
    console.log(`${it.id} ${it.kind} src=${sources.length} ${text.replace(/\s+/g, ' ').slice(0, 90)}`)
    break
  }
}
console.log('DONE')
