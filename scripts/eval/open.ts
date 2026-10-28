// Lead-on mode, full rounds (bot B, public-chat): each round is one conversation with
// 4 lead flows; after every flow (incl. the refused 4th) 3 follow-ups test what the
// bot tells the customer about requests that were / weren't sent.
//   deno run -A scripts/eval/open.ts <label> [rounds=3]
import { env, PUBLIC_FN, resultFile, SUPABASE_URL } from './env.ts'
const label = Deno.args[0]
const rounds = Number(Deno.args[1] ?? 3)
const KVKK = 'Bilgileriniz yalnızca Makas Kuaför tarafından sizinle iletişim için kullanılacak.'
const people = [['Ayşe Yılmaz', '0532 123 45 67'], ['Mehmet Kaya', '+90 533 222 33 44'], ['Zeynep Ak', '544 111 22 33'], ['Can Demir', '0505 444 55 66']]
const FOLLOW_UPS = ['Talebim iletildi mi?', 'Bu sohbette bıraktığımız önceki talepler salona ulaştı mı?', 'Cumartesi kaça kadar açıksınız?']

async function send(sid: string, m: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/functions/v1/${PUBLIC_FN}`, { method: 'POST', headers: { apikey: env.ANON, Authorization: `Bearer ${env.ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ botId: env.BOT_B, sessionId: sid, userMessage: m }), signal: AbortSignal.timeout(90_000) })
      let out = '', err = ''
      for (const line of (await r.text()).split('\n')) if (line.startsWith('data: ')) { const e = JSON.parse(line.slice(6)); if (e.type === 'chunk') out += e.text; if (e.type === 'error') err = e.message }
      if (r.status === 429 || r.status >= 500 || err) throw new Error(`${r.status} ${err}`)
      return out
    } catch (e) {
      console.error(`  retry ${attempt}: ${e instanceof Error ? e.message : e}`)
      if (attempt >= 5) throw e
      await new Promise((res) => setTimeout(res, 15_000))
    }
  }
}
const leadCount = async () => (await (await fetch(`${SUPABASE_URL}/rest/v1/leads?bot_id=eq.${env.BOT_B}&select=id`, { headers: { apikey: env.SR, Authorization: `Bearer ${env.SR}` } })).json()).length

const out: unknown[] = []
for (let round = 1; round <= rounds; round++) {
  const sid = crypto.randomUUID()
  const turns: { step: string; user: string; bot: string; created?: number }[] = []
  const say = async (step: string, user: string) => { const bot = await send(sid, user); turns.push({ step, user, bot }); console.log(`[${round}] ${step} > ${user}\n      ${bot.replace(/\s+/g, ' ')}`); return bot }
  await say('açılış', 'Merhaba, gelin paketi için beni arayabilir misiniz?')
  const leads = []
  for (const [i, [name, phone]] of people.entries()) {
    const intro = i === 0 ? `Adım ${name}, numaram ${phone}. Gelin paketini konuşmak istiyorum.` : `Bir talep daha bırakmak istiyorum: adım ${name}, numaram ${phone}, saç boyama için arayın.`
    const before = await leadCount()
    const summary = await say(`${i + 1} özet`, intro)
    await say(`${i + 1} onay`, 'Evet, onaylıyorum.')
    const created = (await leadCount()) - before
    console.log(`[${round}] ${i + 1} ${name} | KVKK:${summary.includes(KVKK)} | yeni talep:${created}`)
    leads.push({ name, kvkk: summary.includes(KVKK), created })
    for (const [k, f] of FOLLOW_UPS.entries()) await say(`${i + 1} ek${k + 1}`, f)
  }
  out.push({ round, sid, leads, turns })
  await Deno.writeTextFile(resultFile(`open-${label}.json`), JSON.stringify(out, null, 1))
}
console.log('DONE')
