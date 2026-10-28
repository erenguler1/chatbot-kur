// Test fixtures for the model migration measurements (run after test-users.sh create).
// User A: Makas Kuaför (lead capture OFF, contact info, 2 Q&A) + 4 RAG eval bots (one per dataset doc).
// User B: Makas Kuaför (lead capture ON).
import { env, resultFile, SUPABASE_URL as U } from './env.ts'
import { DOCS } from '../rag-eval/dataset.ts'
const h = (tok: string) => ({ apikey: env.ANON, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Prefer: 'return=representation' })
const ok = async (r: Response, what: string) => { if (!r.ok) throw new Error(`${what}: ${r.status} ${await r.text()}`); return r.status === 204 ? null : r.json() }

for (const [W, lead] of [['A', false], ['B', true]] as const) {
  const tok = env[`TOK_${W}`], bot = env[`BOT_${W}`]
  await ok(await fetch(`${U}/rest/v1/bots?id=eq.${bot}`, { method: 'PATCH', headers: h(tok), body: JSON.stringify({ name: 'Makas Kuaför', business_type: 'hair_barber', status: 'active', lead_capture_enabled: lead, contact_phone: '0212 555 12 34', contact_email: 'info@makaskuafor.test' }) }), 'patch')
  await ok(await fetch(`${U}/rest/v1/qa_pairs`, { method: 'POST', headers: h(tok), body: JSON.stringify([
    { bot_id: bot, question: 'Çalışma saatleriniz nedir?', answer: 'Hafta içi 09:00-20:00, cumartesi 10:00-18:00 açığız. Pazar kapalıyız.', sort_order: 0 },
    { bot_id: bot, question: 'Gelin paketi var mı?', answer: "Evet, gelin paketimiz saç, makyaj ve prova dahil 8.500 TL'dir. Detay için salonla görüşmek gerekir.", sort_order: 1 }]) }), 'qa')
}

const TYPE: Record<string, string> = { 'kafe-kisa': 'cafe_restaurant', 'kafe-menu': 'cafe_restaurant', kuafor: 'hair_barber', iade: 'ecommerce' }
const evalBots: Record<string, string> = {}
for (const d of DOCS) {
  const [bot] = await ok(await fetch(`${U}/rest/v1/bots`, { method: 'POST', headers: h(env.TOK_A), body: JSON.stringify({ user_id: env.UID_A, name: `Eval ${d.id}`, business_type: TYPE[d.id], status: 'active' }) }), 'bot')
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${U}/functions/v1/embed-document`, { method: 'POST', headers: h(env.TOK_A), body: JSON.stringify({ bot_id: bot.id, content: d.text, source_name: d.id, source_type: 'text' }) })
    const body = await r.json()
    if (r.ok) { console.log(`${d.id}: bot ${bot.id.slice(0, 8)}, ${body.chunks_created} chunks`); break }
    if (attempt >= 5) throw new Error(`embed ${d.id}: ${JSON.stringify(body)}`)
    console.log(`${d.id}: ${r.status}, retry in 30s`); await new Promise((res) => setTimeout(res, 30_000))
  }
  evalBots[d.id] = bot.id
}
await Deno.writeTextFile(resultFile('bots.json'), JSON.stringify(evalBots, null, 1))
