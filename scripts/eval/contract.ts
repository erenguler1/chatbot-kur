// Contract check: sends the same cases to two public-chat functions (e.g. the live one and a
// refactored copy) and prints any difference in status, content-type, JSON error body and SSE
// event-type sequence. Cases that need no model run first; the rate-limit case sends 31 messages.
//   deno run -A scripts/eval/contract.ts public-chat public-chat-test
import { env, ownerToken, SUPABASE_URL as U } from './env.ts'
const [fnA, fnB] = Deno.args
if (!fnA || !fnB) throw new Error('usage: contract.ts <fnA> <fnB>')
const H = { apikey: env.ANON, Authorization: `Bearer ${env.ANON}`, 'Content-Type': 'application/json' }
type Seen = { status: number; type: string; error: string; events: string; doneKeys: string }
async function call(fn: string, raw: string): Promise<Seen> {
  const r = await fetch(`${U}/functions/v1/${fn}`, { method: 'POST', headers: H, body: raw, signal: AbortSignal.timeout(90_000) })
  const body = await r.text(), type = r.headers.get('content-type') ?? ''
  if (!type.includes('text/event-stream')) {
    let error = body; try { error = JSON.parse(body).error ?? body } catch { /* keep raw */ }
    return { status: r.status, type, error, events: '', doneKeys: '' }
  }
  const types: string[] = []; let doneKeys = ''
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: ')) continue
    const e = JSON.parse(line.slice(6)); types.push(e.type)
    if (e.type === 'done') doneKeys = Object.keys(e).sort().join(',')
  }
  // collapse runs of chunk events: chunk,chunk,done -> chunk…,done
  return { status: r.status, type, error: '', events: types.filter((t, i) => !(t === 'chunk' && types[i - 1] === 'chunk')).join(',') + (types.includes('chunk') ? ' (chunk…)' : ''), doneKeys }
}
const ok = (o: Record<string, unknown>) => JSON.stringify({ botId: env.BOT_A, sessionId: `eval-${crypto.randomUUID()}`, userMessage: 'Çalışma saatleriniz nedir?', ...o })
let diffs = 0
async function compare(name: string, raw: string | (() => string)) {
  const mk = typeof raw === 'string' ? () => raw : raw
  const [a, b] = [await call(fnA, mk()), await call(fnB, mk())]
  const d = (Object.keys(a) as (keyof Seen)[]).filter((k) => a[k] !== b[k])
  if (d.length) diffs++
  console.log(`${d.length ? 'DIFF' : 'same'} | ${name} | ${a.status}/${b.status}${d.length ? ' | ' + d.map((k) => `${k}: ${JSON.stringify(a[k])} vs ${JSON.stringify(b[k])}`).join(' ; ') : ` | ${a.type} ${a.error || a.events} ${a.doneKeys}`}`)
}
await compare('malformed JSON', '{not json')
await compare('missing field', JSON.stringify({ botId: env.BOT_A, sessionId: 'eval-12345678' }))
await compare('sessionId 7 chars', ok({ sessionId: '1234567' }))
await compare('empty message', ok({ userMessage: '   ' }))
await compare('unknown bot', ok({ botId: crypto.randomUUID() }))

// paused bot: toggled with the test user's own token (as the owner), restored in finally.
const tok = await ownerToken()
const patch = (status: string) => fetch(`${U}/rest/v1/bots?id=eq.${env.BOT_A}`, { method: 'PATCH', headers: { apikey: env.ANON, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) })
try {
  const p = await patch('paused'); if (!p.ok) throw new Error(`pause failed: ${p.status}`)
  await compare('paused bot', ok({}))
} finally {
  const r = await patch('active'); if (!r.ok) console.error(`WARNING: restoring bot A to active failed (${r.status}); fix by hand`)
}

// rate limit: 31 messages in one session; both functions get their own session.
async function rate(fn: string) {
  const sid = `eval-${crypto.randomUUID()}`; let last: Seen = await call(fn, ok({ sessionId: sid, userMessage: 'Merhaba' }))
  for (let i = 1; i < 31; i++) last = await call(fn, ok({ sessionId: sid, userMessage: 'Merhaba' }))
  return last
}
{ const [a, b] = [await rate(fnA), await rate(fnB)]
  const d = (Object.keys(a) as (keyof Seen)[]).filter((k) => a[k] !== b[k]); if (d.length) diffs++
  console.log(`${d.length ? 'DIFF' : 'same'} | rate limit (31st message) | ${a.status}/${b.status} | ${a.error}${d.length ? ' | ' + d.join(',') : ''}`) }

await compare('normal question', ok({}))
console.log(diffs ? `${diffs} difference(s)` : 'contract identical')
Deno.exit(diffs ? 1 : 0)
