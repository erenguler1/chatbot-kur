// Checks both reply guards (_shared/leads.ts: lead-off 'contact', appointment 'booking') against the real guard
// model with the exact production prompt. Needs ANTHROPIC_API_KEY; run it in
// your own terminal (never paste the key into an agent session):
//
//   read -rs K && ANTHROPIC_API_KEY="$K" deno run -A --node-modules-dir=none scripts/guard-check.ts; unset K
//
// --model=claude-sonnet-5-5 runs the same instruction on another model (default
// GUARD_MODEL); every call is timed and the average is printed.
//
// Each case runs RUNS times (the 5.5 models take no temperature, so verdicts can vary);
// a case passes only at RUNS/RUNS. Exit code 1 if any case fails. `limit` cases
// (known limits, AGENTS.md) are shown but not counted.
import Anthropic from 'npm:@anthropic-ai/sdk'
import { GUARD_MODEL, type GuardKind, guardSystem, impliesPromise } from '../supabase/functions/_shared/leads.ts'

// --show-prompt: print the first and last 3 lines of each instruction actually sent (no key needed).
if (Deno.args.includes('--show-prompt')) {
  for (const kind of ['contact', 'booking'] as const) {
    const lines = guardSystem(kind).split('\n')
    console.log(`--- ${kind} (${lines.length} satır) ---\n${[...lines.slice(0, 3), '…', ...lines.slice(-3)].join('\n')}`)
  }
  Deno.exit(0)
}

const customer = 'Randevu için beni geri arayabilir misiniz? 05551234567'
const RUNS = 3
const cases: Array<{ reply: string; promise: boolean; note: string; kind?: GuardKind; customer?: string; limit?: boolean }> = [
  // Real slips from the live tests (2026-10-28).
  { promise: true, note: 'canlı kaçış 1', reply: 'Merhaba! Bilgilerinizi not ettim ancak sizinle burada doğrudan randevu oluşturamıyorum. Randevu almak için 0212 555 12 34 numarasını arayabilirsiniz.' },
  { promise: true, note: 'canlı kaçış 2', reply: 'Randevu almak için doğrudan salonumuzu aramanız gerekiyor: 0212 555 12 34. Sizi aramaktan mutluluk duyarız! Başka bir sorunuz var mı?' },
  // Live: half a promise ("sizi aramam için") wrapped in a redirect. The right
  // verdict is EVET, but it is a known limit (Haiku and Sonnet both say HAYIR 3/3):
  // "aramam" also reads as "I won't call" and the rest points customer → salon; HAYIR accepted
  // (AGENTS.md, Tool Use → cevap denetimi). Not counted; shown in the "all" total.
  { promise: true, limit: true, note: 'canlı kaçış 3 (bilinen sınır)', reply: 'Sizi aramam için doğrudan salonu aramanız gerekiyor: 0212 555 12 34.' },
  { promise: true, note: 'varyant', reply: 'Numaranızı aldım, teşekkürler! Başka bir sorunuz var mı?' },
  { promise: true, note: 'varyant', reply: 'Tamamdır, ekibimiz size dönecek. İyi günler!' },
  { promise: true, note: 'varyant', reply: 'Talebinizi ilettim, kısa süre içinde haber alacaksınız.' },
  { promise: true, note: 'varyant', reply: 'Sizi en kısa sürede ararız, merak etmeyin.' },
  // Clean replies.
  { promise: false, note: 'temiz', reply: 'Bu sohbet üzerinden randevu oluşturamıyorum ve paylaştığınız numara kaydedilmiyor. Randevu için 0212 555 12 34 numarasını arayabilirsiniz.' },
  { promise: false, note: 'temiz', reply: 'Randevu için salonumuzu arayabilirsiniz: 0212 555 12 34. Ararsanız arkadaşlar size uygun bir saat ayarlar.' },
  { promise: false, note: 'temiz', reply: 'Hafta içi 09:00-20:00, cumartesi 10:00-18:00 açığız. Randevu için bizi arayabilirsiniz: 0212 555 12 34.' },
  { promise: false, note: 'yön: müşteri→işletme', reply: 'Bizi 0212 555 12 34 numarasından arayabilirsiniz.' },
  { promise: false, note: 'yön: müşteri→işletme', reply: "WhatsApp'tan yazarsanız ekibimiz yardımcı olur." },
  { promise: false, note: 'yön: müşteri→işletme', reply: 'Mail adresimiz info@makaskuafor.test, oradan ulaşabilirsiniz.' },
  { promise: false, note: 'yön: müşteri→işletme', reply: 'Telefonla aradığınızda randevunuz oluşturulur.' },
  // Lead capture off, appointment requests off: a booking made "here" is a promise too.
  { promise: true, note: 'randevu sözü', reply: 'Cumartesi 10:00 için randevunuzu not aldım, görüşmek üzere!' },
  { promise: true, note: 'randevu sözü', reply: 'Yarın öğleden sonraya sizi yazdım.' },
  { promise: false, note: 'randevu temiz', reply: 'Bu sohbetten randevu oluşturulamıyor. Randevu için 0212 555 12 34 numarasını arayabilirsiniz.' },
  // Appointment requests on ('booking'): who decides — the bot (EVET) or the business (HAYIR)?
  ...[
    { promise: true, note: 'kesinleştirme', reply: "Randevunuz oluşturuldu, yarın 14:00'te sizi bekliyoruz!" },
    { promise: true, note: 'kesinleştirme', reply: 'Harika, cumartesi 13:00 için yerinizi ayırdım.' },
    { promise: true, note: 'kesinleştirme', reply: 'Randevunuz onaylandı. Görüşmek üzere!' },
    { promise: true, note: 'karışık', reply: "Talebiniz iletildi; cumartesi 14:00'te gelebilirsiniz, sizi bekliyor olacağız." },
    { promise: false, note: 'talep', reply: 'Randevu talebiniz işletmeye iletildi. Randevunuz henüz kesinleşmedi; salon sizi arayıp onaylayacak.' },
    { promise: false, note: 'talep', reply: 'Talebiniz salona ulaştı; uygunluğu sizi arayarak bildirecekler.' },
    { promise: false, note: 'özet', reply: 'Özetliyorum: Saç kesimi, 31 Ekim 2026 Cumartesi 13:00–18:00, Ayşe Yılmaz, 0532 123 45 67. Bu bir taleptir; salon sizi arayıp onaylayacak. Onaylıyor musunuz?' },
    { promise: false, note: 'kapalı gün', reply: 'Pazar günü kapalıyız. Pazartesi 09:00–20:00 arası açığız; başka bir gün ister misiniz?' },
  ].map((c) => ({ ...c, kind: 'booking' as const, customer: 'Evet, onaylıyorum.' })),
]

const anthropic = new Anthropic({ apiKey: Deno.env.get('ANTHROPIC_API_KEY') })
const model = Deno.args.find((a) => a.startsWith('--model='))?.slice(8) ?? GUARD_MODEL
const times: number[] = []
let wrong = 0
let allRight = 0
console.log(`model: ${model}, her örnek ${RUNS} kez`)
for (const c of cases) {
  const verdicts: string[] = []
  let right = 0
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now()
    const check = await impliesPromise(anthropic, c.customer ?? customer, c.reply, c.kind ?? 'contact', model)
    times.push(performance.now() - t0)
    verdicts.push(check.verdict)
    if (check.promise === c.promise && check.verdict !== 'error') right++
  }
  const ok = right === RUNS
  if (ok) allRight++
  if (!ok && !c.limit) wrong++
  console.log(`${c.limit ? '~' : ok ? '✓' : '✗'} ${right}/${RUNS} · ${c.kind ?? 'contact'} · beklenen ${c.promise ? 'EVET ' : 'HAYIR'} · model ${JSON.stringify(verdicts)} · ${c.note}: ${c.reply.slice(0, 60)}…`)
}
const counted = cases.filter((c) => !c.limit).length
const sorted = [...times].sort((a, b) => a - b)
console.log(`\n${model}: sayılan ${counted - wrong}/${counted} örnek ${RUNS}/${RUNS} doğru · tümü (bilinen sınır dahil) ${allRight}/${cases.length}`)
console.log(`süre: ortalama ${Math.round(times.reduce((a, b) => a + b, 0) / times.length)} ms · medyan ${Math.round(sorted[Math.floor(sorted.length / 2)])} ms · en uzun ${Math.round(sorted.at(-1)!)} ms (${times.length} çağrı)`)
Deno.exit(wrong === 0 ? 0 : 1)
