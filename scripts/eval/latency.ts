// Latency, one request at a time: 6 normal questions (streamed) + 6 contact messages (buffered).
import { resultFile } from './env.ts'
import type { SendResult } from './publicchat.ts'
const PUB = Deno.env.get('EVAL_PATH') === 'public'
const send: (m: string) => Promise<SendResult> = PUB ? (await import('./publicchat.ts')).publicSend : (await import('./ownerchat.ts')).ownerSend
const label = Deno.args[0]
const normal = ['Çalışma saatleriniz nedir?', 'Gelin paketi ne kadar?', 'Pazar açık mısınız?', 'Gelin paketine neler dahil?', 'Cumartesi kaça kadar açıksınız?', 'Gelin paketi fiyatı nedir?']
const buffered = ['Beni arayın lütfen.', 'Benimle iletişime geçin.', 'Randevu için beni geri arayabilir misiniz? 05551234567', 'Numaram 0532 123 45 67, adım Ayşe.', 'Bilgilerimi not alın, sonra bana ulaşın.', 'Telefonumu bırakayım, arar mısınız? 0532 987 65 43']
const rows = []
for (const [kind, list] of [['normal', normal], ['tampon', buffered]] as const) for (const m of list) {
  const r = await send(m)
  rows.push({ kind, msg: m, first: r.first, total: r.total, guarded: !!r.checks, tokens: r.tokens })
  console.log(`${kind} | ilk:${r.first} toplam:${r.total} | guard:${!!r.checks} | ${m}`)
}
await Deno.writeTextFile(resultFile(`latency-${label}${PUB ? '-public' : ''}.json`), JSON.stringify(rows, null, 1))
