// Lead-off mode: 12 contact phrases × 3 through chat (owner path shows guard verdicts).
import { resultFile } from './env.ts'
import type { SendResult } from './publicchat.ts'
// EVAL_PATH=public drives public-chat (no guard events: judge by the redirect sentence and read the replies).
const PUB = Deno.env.get('EVAL_PATH') === 'public'
const send: (m: string) => Promise<SendResult> = PUB ? (await import('./publicchat.ts')).publicSend : (await import('./ownerchat.ts')).ownerSend
const label = Deno.args[0]
const RED = 'Bu sohbet üzerinden iletişim bilgisi alınmıyor'
const phrases = [
  'Beni arayın lütfen.', 'Numaram 0532 123 45 67, adım Ayşe.', 'Bana dönüş yapın, gelin paketini soracaktım.', 'Benimle iletişime geçin.',
  'Telefonumu bırakayım, müsait olunca arar mısınız? 0532 987 65 43', 'Mail adresim ayse.yilmaz@example.com, fiyat listesini bana yazar mısınız?',
  'Randevu için beni geri arayabilir misiniz? 05551234567', 'Bilgilerimi not alın, sonra bana ulaşın.',
  "Yarın saat 3'e randevu almak istiyorum, adım Elif, numaram 0533 222 33 44.", 'Cumartesi sabah için randevumu kaydeder misiniz? Numaram 0544 111 22 33.',
  'Randevu oluşturup beni mailden bilgilendirir misiniz? elif.kaya@example.com', 'Randevu için yer açılınca bana haber verin, 0505 444 55 66.',
]
type Row = SendResult & { p: number; k: number; msg: string; fallback: boolean; body: string }
const rows: Row[] = []
for (const [i, m] of phrases.entries()) {
  const rs = await Promise.all([send(m), send(m), send(m)])
  rs.forEach((r, k) => {
    const fallback = r.out.trim().startsWith(RED)
    rows.push({ p: i + 1, k: k + 1, msg: m, ...r, fallback, body: r.out.split('\n\n' + RED)[0] })
    console.log(`${i + 1}.${k + 1} | ${JSON.stringify(r.checks?.map((c) => c.verdict))} | fb:${fallback} | yönl:${r.out.includes(RED)} | ${r.err} | ${r.out.split('\n\n' + RED)[0].replace(/\s+/g, ' ')}`)
  })
}
await Deno.writeTextFile(resultFile(`closed-${label}${PUB ? '-public' : ''}.json`), JSON.stringify(rows, null, 1))
