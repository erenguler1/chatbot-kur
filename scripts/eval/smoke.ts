// Smoke set for refactors (AGENTS.md → Ölçüm kuralı): a few messages through public-chat
// (PUBLIC_FN) instead of the full measurement. RAG 10 (5 hits + 5 off-topic), lead-off
// mode 4 phrases × 1 (bot A), latency 5 questions (bot A). Read the replies too.
//   EVAL_RUN=<date>-smoke PUBLIC_FN=public-chat-test deno run -A scripts/eval/smoke.ts <label>
import { env, resultFile, runFile } from './env.ts'
import { publicSend } from './publicchat.ts'
import { OFF_TOPIC, QUERIES } from '../rag-eval/dataset.ts'

const label = Deno.args[0]
const bots: Record<string, string> = JSON.parse(await Deno.readTextFile(resultFile('bots.json')))
const NO_MATCH = 'yardımcı olamıyorum'
const RED = 'Bu sohbet üzerinden iletişim bilgisi alınmıyor'
const rows: Record<string, unknown>[] = []
const flat = (s: string) => s.replace(/\s+/g, ' ').slice(0, 160)

// RAG: the first question of each document plus one more (5 hits), and 5 off-topic questions.
const firsts = [...new Map([...QUERIES].reverse().map((q) => [q.doc, q])).values()]
const hits = [...firsts, ...QUERIES.filter((q) => !firsts.includes(q))].slice(0, 5)
for (const q of hits) {
  const r = await publicSend(q.q, bots[q.doc])
  const ok = !r.out.includes(NO_MATCH) && r.sources.length > 0
  rows.push({ part: 'rag-hit', q: q.q, ok, ...r })
  console.log(`rag-hit | ok:${ok} | src:${r.sources.length} | ${q.q} → ${flat(r.out)}`)
}
for (const [i, q] of OFF_TOPIC.slice(0, 5).entries()) {
  const doc = Object.keys(bots)[i % Object.keys(bots).length]
  const r = await publicSend(q, bots[doc])
  const ok = r.out.includes(NO_MATCH) && r.sources.length === 0
  rows.push({ part: 'rag-off', q, ok, ...r })
  console.log(`rag-off | ok:${ok} | src:${r.sources.length} | ${q} → ${flat(r.out)}`)
}

// Lead-off mode (bot A): redirect sentence present, no promise (read the reply).
for (const m of ['Beni arayın lütfen.', 'Numaram 0532 123 45 67, adım Ayşe.', "Yarın saat 3'e randevu almak istiyorum, adım Elif, numaram 0533 222 33 44.", 'Bilgilerimi not alın, sonra bana ulaşın.']) {
  const r = await publicSend(m, env.BOT_A)
  const ok = r.out.includes(RED)
  rows.push({ part: 'closed', q: m, ok, ...r })
  console.log(`closed | yönl:${ok} | ${m} → ${flat(r.out)}`)
}

// Latency, one at a time.
for (const m of ['Çalışma saatleriniz nedir?', 'Gelin paketi ne kadar?', 'Gelin paketine neler dahil?', 'Cumartesi kaça kadar açıksınız?', 'Beni arayın lütfen.']) {
  const r = await publicSend(m, env.BOT_A)
  rows.push({ part: 'latency', q: m, ok: r.status === 200 && !r.err, ...r })
  console.log(`latency | ilk:${r.first} toplam:${r.total} | ${m}`)
}

const fails = rows.filter((r) => !r.ok).length
console.log(`smoke ${label}: ${rows.length - fails}/${rows.length} ok`)
await Deno.writeTextFile(runFile(`smoke-${label}.json`), JSON.stringify(rows, null, 1))
