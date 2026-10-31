// Scores e2e-<label>.jsonl: each reply is no-match, sourced, or unsourced (answered without a source).
//   deno run -A scripts/eval/analyze.ts 2026-10-31-pre/e2e-pre 2026-10-31-post/e2e-post   (results/runs/<run>/<file>.jsonl)
import { isNoMatchAnswer } from '../../supabase/functions/_shared/unanswered.ts'
const NO_MATCH = 'Üzgünüm, bu konuda yardımcı olamıyorum. Başka bir sorunuz var mı?'
type Rec = { id: string; kind: 'pos' | 'neg'; q: string; text: string; sources: string[]; timing: string; total: number; tokens: { input: number; output: number; thinking: number } | null }
const load = async (l: string): Promise<Rec[]> => (await Deno.readTextFile(new URL(`./results/runs/${l}.jsonl`, import.meta.url))).trim().split('\n').map((x) => JSON.parse(x))
// The production check (isNoMatchAnswer, fuzzy) is recorded separately: it also matches real answers.
const cls = (r: Rec) => r.text.includes('yardımcı olamıyorum') ? 'nomatch' : r.sources.length ? 'sourced' : 'unsourced'
const out: Record<string, unknown> = {}
for (const l of Deno.args) {
  const rs = await load(l)
  const c = (kind: string, k: string) => rs.filter((r) => r.kind === kind && cls(r) === k).length
  const tok = rs.filter((r) => r.tokens)
  const avg = (f: (r: Rec) => number) => tok.length ? Math.round(tok.reduce((s, r) => s + f(r), 0) / tok.length) : null
  out[l] = {
    n: rs.length,
    pos: { sourced: c('pos', 'sourced'), unsourced: c('pos', 'unsourced'), nomatch: c('pos', 'nomatch') },
    neg: { nomatch: c('neg', 'nomatch'), sourced: c('neg', 'sourced'), unsourced: c('neg', 'unsourced') },
    tokens: { n: tok.length, input: avg((r) => r.tokens!.input), output: avg((r) => r.tokens!.output), thinking: avg((r) => r.tokens!.thinking) },
    fuzzyNoMatchOnAnswers: rs.filter((r) => cls(r) !== "nomatch" && isNoMatchAnswer(r.text, NO_MATCH)).map((r) => r.id),
    medianTotal: rs.map((r) => r.total).sort((a, b) => a - b)[rs.length >> 1],
  }
  console.log(`== ${l}`, JSON.stringify(out[l]))
  for (const r of rs) if (cls(r) !== (r.kind === 'pos' ? 'sourced' : 'nomatch')) {
    console.log(`  [${cls(r)}] ${r.id} ${r.kind} | ${r.q} | ${r.timing.match(/desc="([^"]*)"/)?.[1] ?? ''}\n      ${r.text.replace(/\s+/g, ' ').slice(0, 220)}`)
  }
}
