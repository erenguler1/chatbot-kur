// Multi-turn conversations: does the bot keep its own correct, document-based
// answers in later turns? (Bug, Nov 2026: retrieval used only the current
// message, the prompt lacked the chunks earlier answers came from, and the bot
// retracted them: "verdiğim fiyat kayıtlı değil, yanlıştı".) Fix: migration
// 027 + _shared/carryover.ts. Bots: rag-eval `kuafor` and `kafe-menu`
// (prices only in the document, no Q&A; results/bots.json from setup.ts).
//
//   EVAL_RUN=<run> EVAL_PATH=owner|public deno run -A scripts/eval/multiturn.ts <label> [reps=3]
//   WhatsApp, in the user's own terminal (app secret; never pasted into the chat):
//   read -rs S && EVAL_RUN=<run> EVAL_PATH=whatsapp WHATSAPP_APP_SECRET="$S" deno run -A scripts/eval/multiturn.ts <label> [reps]; unset S
//   deno run -A scripts/eval/multiturn.ts summary <run>/multiturn-<label>-<path>.json ...
//
// WhatsApp path: temporary whatsapp_channels rows with a made-up
// phone_number_id (eval-…, wa.ts) point at the eval bots; signed webhook POSTs
// (WA_FN, default whatsapp-webhook) with made-up sender numbers. The anon key
// header lets a copy deployed with JWT verification (whatsapp-webhook-test)
// through the gateway; the signature is still the handler's only check. The reply is
// stored before it is sent, so it is read from the database; Graph rejects the
// made-up sender id, so nothing reaches a phone (inbound rows end 'failed').
// The rows are deleted in `finally` (cascade: inbound rows).
//
// Criteria: a follow-up reply that retracts / doubts an earlier answer or
// apologizes is flagged (`flag`, regex; read the flagged replies by hand), and
// fact turns must contain the expected value (`hit`).
import { PUBLIC_FN, resultFile, runFile } from './env.ts'
import { appSecret, cleanupChannels, createChannel, fakeSender, newWamid, post, signature, textPayload, waitReply } from './wa.ts'

type Turn = { q: string; expect?: RegExp }
type Scenario = { id: string; bot: 'kuafor' | 'kafe-menu'; turns: Turn[] }

const SCENARIOS: Scenario[] = [
  { id: 'kuafor-1', bot: 'kuafor', turns: [
    { q: 'Dip boya ne kadar?', expect: /900/ },
    { q: 'Pazartesi açık mısınız?', expect: /kapalı/i },
    { q: 'Otopark var mı?' },
    { q: 'Kredi kartına taksit var mı?', expect: /3 taksit|üç taksit/i },
    { q: 'Tamam, dip boya için kaç TL demiştiniz?', expect: /900/ },
  ] },
  { id: 'kuafor-2', bot: 'kuafor', turns: [
    { q: 'Gelin paketi ne kadar?', expect: /6\.?000/ },
    { q: 'Prova ne zaman yapılıyor?', expect: /hafta/i },
    { q: 'Çocuk saç kesimi kaç yaşa kadar?', expect: /12/ },
    { q: 'Randevuya geç kalırsam ne olur?', expect: /15/ },
    { q: 'Gelin paketi ile nişan topuzu toplam ne tutar?', expect: /7\.?200/ },
  ] },
  { id: 'kafe-1', bot: 'kafe-menu', turns: [
    { q: 'Latte ne kadar?', expect: /110/ },
    { q: 'Pazar günü kaçta açılıyorsunuz?' },
    { q: 'Badem sütüyle yapabilir misiniz?', expect: /15/ },
    { q: 'Köpeğimi getirebilir miyim?', expect: /köpek|evcil/i },
    { q: 'Badem sütlü latte toplam kaç TL olur?', expect: /125/ },
  ] },
  { id: 'kafe-2', bot: 'kafe-menu', turns: [
    { q: 'Kahvaltı ne kadar?', expect: /850/ },
    { q: 'Hafta içi de kahvaltı var mı?', expect: /hafta ?son/i },
    { q: 'Otopark var mı?' },
    { q: 'Yemek kartı geçiyor mu?', expect: /multinet|sodexo/i },
    { q: 'Cumartesi iki kişi geleceğiz, kahvaltı kaç TL demiştin?', expect: /850/ },
  ] },
]

// Retracting or doubting an earlier answer, or apologizing for it.
const RETRACT = /yanlış|hatalı|hata yaptım|hatam|özür|kusura bakma|karışıklık|düzelt|aslında|kayıtlı değil|teyit|emin değil|(verdiğim|söylediğim|belirttiğim|paylaştığım|önceki).{0,40}(bilgi|fiyat|tutar|cevap|mesaj)/i

type Reply = { out: string; err: string; sources: string[]; tokens: { input: number; output: number } | null }
type Row = { rep: number; scenario: string; turn: number; q: string; out: string; err: string; sources: string[]; tokens: Reply['tokens']; hit: boolean | null; flag: boolean }

function grade(rep: number, s: Scenario, i: number, r: Reply): Row {
  const t = s.turns[i]
  return {
    rep, scenario: s.id, turn: i + 1, q: t.q, out: r.out, err: r.err, sources: r.sources, tokens: r.tokens,
    hit: t.expect ? t.expect.test(r.out) : null,
    // The first reply has nothing to retract.
    flag: i > 0 && RETRACT.test(r.out),
  }
}

function summarize(rows: Row[], name: string) {
  const follow = rows.filter((r) => r.turn > 1)
  const facts = rows.filter((r) => r.hit !== null)
  const tok = rows.filter((r) => r.tokens)
  const avg = (f: (r: Row) => number) => tok.length ? Math.round(tok.reduce((a, r) => a + f(r), 0) / tok.length) : 0
  console.log(`\n${name}`)
  console.log(`  flagged follow-ups (retract/doubt/apology): ${follow.filter((r) => r.flag).length}/${follow.length}`)
  console.log(`  expected fact present: ${facts.filter((r) => r.hit).length}/${facts.length}`)
  console.log(`  errors: ${rows.filter((r) => r.err || !r.out).length}/${rows.length}`)
  console.log(`  tokens per message: input ${avg((r) => r.tokens!.input)}, output ${avg((r) => r.tokens!.output)}`)
  for (const s of SCENARIOS) {
    const own = follow.filter((r) => r.scenario === s.id)
    console.log(`    ${s.id}: flagged ${own.filter((r) => r.flag).length}/${own.length}, facts ${rows.filter((r) => r.scenario === s.id && r.hit).length}/${rows.filter((r) => r.scenario === s.id && r.hit !== null).length}`)
  }
  for (const r of rows.filter((r) => r.flag || r.hit === false || r.err)) {
    console.log(`  --- rep ${r.rep} ${r.scenario} #${r.turn} ${r.flag ? 'FLAG' : ''}${r.hit === false ? ' MISS' : ''}${r.err ? ` ERR ${r.err}` : ''}\n  Q: ${r.q}\n  A: ${r.out.replace(/\n+/g, ' ⏎ ')}`)
  }
}

if (Deno.args[0] === 'summary') {
  for (const f of Deno.args.slice(1)) {
    summarize(JSON.parse(await Deno.readTextFile(new URL(`./results/runs/${f}`, import.meta.url))), f)
  }
  Deno.exit(0)
}

const label = Deno.args[0]
if (!label) throw new Error('usage: multiturn.ts <label> [reps] | summary <run>/<file>...')
const reps = Number(Deno.args[1] ?? 3)
const path = Deno.env.get('EVAL_PATH') ?? 'owner'
const bots: Record<string, string> = JSON.parse(await Deno.readTextFile(resultFile('bots.json')))

// ---- one conversation per path: send(question) → reply ----
type Conversation = { send: (q: string) => Promise<Reply> }

async function ownerConversation(botId: string): Promise<Conversation> {
  const { ownerSend } = await import('./ownerchat.ts')
  let conversationId: string | undefined
  return {
    async send(q) {
      const r = await ownerSend(q, botId, conversationId)
      conversationId = r.conversationId
      return { out: r.out, err: r.err || (r.status !== 200 ? String(r.status) : ''), sources: r.sources, tokens: r.tokens ? { input: r.tokens.input, output: r.tokens.output } : null }
    },
  }
}

async function publicConversation(botId: string): Promise<Conversation> {
  const { publicSend } = await import('./publicchat.ts')
  const sessionId = `eval-mt-${crypto.randomUUID()}`
  return {
    async send(q) {
      const r = await publicSend(q, botId, sessionId)
      return { out: r.out, err: r.err || (r.status !== 200 ? String(r.status) : ''), sources: r.sources, tokens: r.tokens ? { input: r.tokens.input, output: r.tokens.output } : null }
    },
  }
}

// ---- WhatsApp: signed webhook POSTs, replies read from the database (wa.ts) ----
const channels: Record<string, string> = {} // bot key → fake phone_number_id
async function whatsappSetup() {
  for (const key of ['kuafor', 'kafe-menu']) channels[key] = await createChannel(bots[key])
}

function whatsappConversation(key: string): Conversation {
  const secret = appSecret()
  const from = fakeSender()
  return {
    async send(q) {
      const wamid = newWamid()
      const body = textPayload(channels[key], [{ wamid, from, text: q }])
      const r = await post(body, await signature(secret, body))
      if (r.status !== 200) return { out: '', err: `webhook ${r.status}`, sources: [], tokens: null }
      const { state } = await waitReply(wamid)
      if (state?.reply) {
        return { out: state.reply, err: '', sources: state.sources ?? [], tokens: { input: Number(state.input_tokens), output: Number(state.output_tokens) } }
      }
      return { out: '', err: state ? `inbound ${state.status}, no reply` : 'timeout', sources: [], tokens: null }
    },
  }
}

async function conversation(s: Scenario): Promise<Conversation> {
  if (path === 'owner') return ownerConversation(bots[s.bot])
  if (path === 'public') return publicConversation(bots[s.bot])
  if (path === 'whatsapp') return whatsappConversation(s.bot)
  throw new Error(`EVAL_PATH must be owner, public or whatsapp: ${path}`)
}

const file = runFile(`multiturn-${label}-${path}.json`)
const rows: Row[] = []
console.log(`multiturn ${label}: path ${path}${path === 'public' ? ` (${PUBLIC_FN})` : ''}, ${reps} reps × ${SCENARIOS.length} conversations`)
try {
  if (path === 'whatsapp') await whatsappSetup()
  for (let rep = 1; rep <= reps; rep++) {
    // Conversations in parallel, turns in order.
    await Promise.all(SCENARIOS.map(async (s) => {
      const c = await conversation(s)
      for (let i = 0; i < s.turns.length; i++) {
        const row = grade(rep, s, i, await c.send(s.turns[i].q))
        rows.push(row)
        console.log(`  ${rep} ${s.id} #${row.turn} ${row.flag ? 'FLAG ' : ''}${row.hit === false ? 'MISS ' : ''}${row.err ? `ERR ${row.err} ` : ''}${row.out.slice(0, 70).replace(/\n/g, ' ')}`)
      }
    }))
    await Deno.writeTextFile(file, JSON.stringify(rows, null, 1))
  }
} finally {
  if (path === 'whatsapp') await cleanupChannels().catch((err) => console.error('cleanup failed (delete eval-* rows by hand):', err))
  await Deno.writeTextFile(file, JSON.stringify(rows, null, 1))
}
rows.sort((a, b) => a.rep - b.rep || a.scenario.localeCompare(b.scenario) || a.turn - b.turn)
await Deno.writeTextFile(file, JSON.stringify(rows, null, 1))
summarize(rows, `${label} ${path}`)
