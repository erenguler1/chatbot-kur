// Reply-guard cost from the measurement results (owner path shows each guard
// call's tokens in `checks`): closed-<label>.json and appointments-<label>.json.
//   deno run -A scripts/eval/guardcost.ts <label> [baseline $ per 1000 messages]
// Prices: GUARD_MODEL (Sonnet 5.5) $2 / $10 per MTok in / out; Haiku 5.5 for comparison.
import { resultFile } from './env.ts'
const label = Deno.args[0]
const baseline = Number(Deno.args[1] ?? 6.81) // 1000 messages, Sonnet 5.5 chat (AGENTS.md, Oct 2026)
type Check = { verdict: string; inputTokens?: number; outputTokens?: number }
const read = async (name: string) => {
  try { return JSON.parse(await Deno.readTextFile(resultFile(name))) } catch { return null }
}
const guarded: Check[][] = []
const closed = await read(`closed-${label}.json`)
for (const r of closed ?? []) if (r.checks) guarded.push(r.checks)
const appt = await read(`appointments-${label}.json`)
for (const r of appt?.off ?? []) if (r.checks) guarded.push(r.checks)
for (const r of appt?.latency ?? []) if (r.checks) guarded.push(r.checks)
const withTokens = guarded.filter((cs) => cs.every((c) => typeof c.inputTokens === 'number'))
if (withTokens.length === 0) {
  console.log('denetim token\'ı olan kayıt yok')
  Deno.exit(1)
}
const cost = (cs: Check[], inP: number, outP: number) => cs.reduce((s, c) => s + (c.inputTokens! * inP + c.outputTokens! * outP) / 1e6, 0)
const avg = (f: (cs: Check[]) => number) => withTokens.reduce((s, cs) => s + f(cs), 0) / withTokens.length
const sonnet = avg((cs) => cost(cs, 2, 10))
const haiku = avg((cs) => cost(cs, 0.1, 0.5))
const calls = avg((cs) => cs.length)
const tokIn = avg((cs) => cs.reduce((s, c) => s + c.inputTokens!, 0))
console.log(`${withTokens.length} denetlenen mesaj · mesaj başına ${calls.toFixed(2)} denetim çağrısı · ${Math.round(tokIn)} giriş token'ı`)
console.log(`denetlenen mesaj başına: Sonnet 5.5 $${sonnet.toFixed(5)} (Haiku 5.5 olsaydı $${haiku.toFixed(5)})`)
for (const share of [0.05, 0.1, 0.3]) {
  const add = sonnet * 1000 * share
  console.log(`1000 mesajın %${share * 100}'i denetlenirse: +$${add.toFixed(3)} (taban ~$${baseline} → %${((add / baseline) * 100).toFixed(1)} artış)`)
}
console.log('Not: ikinci taslağın (yeniden üretim) sohbet modeli token\'ları messages tablosundaki cevap token\'larında; burada yalnızca denetim çağrıları var.')
