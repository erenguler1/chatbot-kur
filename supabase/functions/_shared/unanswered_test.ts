import { assertEquals } from 'jsr:@std/assert@1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { isNoMatchAnswer, maskPersonalData, recordUnanswered } from './unanswered.ts'

Deno.test('maskPersonalData masks phones, e-mails, ID, IBAN and card numbers', () => {
  const cases: [string, string][] = [
    ['Beni 0532 123 45 67 numaradan arar mısınız?', 'Beni [telefon] numaradan arar mısınız?'],
    ['+90 (212) 555-12-12 bu numara doğru mu', '[telefon] bu numara doğru mu'],
    ['5321234567 whatsapp var mı', '[telefon] whatsapp var mı'],
    ['ayse.yilmaz@gmail.com adresine fatura atın', '[e-posta] adresine fatura atın'],
    ['TC kimlik 12345678901 ile rezervasyon', 'TC kimlik [kimlik no] ile rezervasyon'],
    ['IBAN TR33 0006 1005 1978 6457 8413 26 doğru mu?', 'IBAN [IBAN] doğru mu?'],
    ['kartım 4111 1111 1111 1111 çekmedi', 'kartım [kart no] çekmedi'],
  ]
  for (const [input, expected] of cases) assertEquals(maskPersonalData(input), expected)
})

Deno.test('maskPersonalData leaves prices, hours and dates alone', () => {
  for (const s of [
    'Latte 110 TL mi?',
    'Pazar 10:00-22:00 açık mısınız?',
    '2.000 TL üzeri kargo bedava mı',
    '25.12.2026 tarihinde açık mısınız',
    '3 kişilik masa var mı',
  ]) {
    assertEquals(maskPersonalData(s), s)
  }
})

Deno.test('isNoMatchAnswer finds the no-match message after a short greeting, ignores an empty one', () => {
  const msg = 'Üzgünüm, bu konuda yardımcı olamıyorum. Başka bir sorunuz var mı?'
  assertEquals(isNoMatchAnswer(msg, msg), true)
  // Seen in the model-migration runs (both models): greeting, line breaks, an offer after it.
  assertEquals(isNoMatchAnswer(`Merhaba! 😊\n\n${msg}`, msg), true)
  assertEquals(isNoMatchAnswer(`Merhaba! Ben bir kafe asistanıyım. ${msg} İsterseniz bir iletişim talebi bırakabilirsiniz.`, msg), true)
  assertEquals(isNoMatchAnswer('Latte 110 TL.', msg), false)
  assertEquals(isNoMatchAnswer('Latte 110 TL.', '  '), false)
})

Deno.test('isNoMatchAnswer: an answer that only quotes the message after real content is not a no-match', () => {
  const msg = 'Üzgünüm, bu konuda yardımcı olamıyorum. Başka bir sorunuz var mı?'
  assertEquals(isNoMatchAnswer(`Latte 110 TL, cappuccino 110 TL, flat white 120 TL; bitki çayları 75 TL. Fiyat dışında: ${msg}`, msg), false)
  // A reworded message no longer counts: the prompt asks for it verbatim.
  assertEquals(isNoMatchAnswer('Bu konuda bilgim yok maalesef, başka bir sorunuz var mı?', msg), false)
})

// Real answers from the documents that the word-overlap check (v0.3) took for
// no-match because their sign-off shares words with the message: sources were
// hidden and the question was logged as unanswered (model migration, Oct 2026).
const ANSWERED = [
  // p3: Cheesecake kaç lira?
  "Merhaba! San Sebastian cheesecake'imiz **160 TL**. 😊 Başka bir sorunuz varsa yardımcı olmaktan mutluluk duyarım!",
  // p5: Rezervasyon nasıl yapabilirim?
  "Merhaba! 😊 Rezervasyon için **0216 555 12 34** numaralı telefonu arayabilirsiniz. Başka bir konuda yardımcı olabileceğim bir şey var mı?",
  // p11: Kahvaltı saat kaçta bitiyor?
  "Merhaba! Serpme kahvaltımız hafta sonu 09:00-14:00 arası servis ediliyor, yani 14:00'te bitiyor. Başka bir sorunuz varsa yardımcı olmaktan memnuniyet duyarım! ☕",
  // p14: Köpeğimle gelebilir miyim?
  "Tabii ki! Bahçemiz evcil hayvan dostudur, köpeğinizle rahatça gelebilirsiniz. Üstelik köpekler için su kabı da bulunuyor. 🐕 Başka bir sorunuz varsa yardımcı olmaktan mutluluk duyarım!",
  // p31: Mayo iade edilebilir mi?
  "Mayolar için iade politikamız şöyle: **Ambalajı açılmış mayo iade edilemez.** Hijyen nedeniyle mayolar da dahil olmak üzere iç giyim ürünlerinde bu kural geçerli. Eğer mayonun ambalajı hiç açılmadıysa ve diğer iade koşullarını sağlıyorsa iade edebilirsiniz. Ancak ambalaj bir kez açıldıysa maalesef iade alamıyoruz. Başka bir konuda yardımcı olabileceğim bir şey var mı?",
  // p32: Etiketi kopardım, yine de iade olur mu?
  "Merhaba! Maalesef etiket koparılmış ürünler iade edilemiyor. İade koşullarımıza göre ürünün kullanılmamış, **etiketi koparılmamış** ve orijinal ambalajında olması gerekiyor. Bu koşul hem sizin hem de diğer müşterilerimizin güvenliği için gerekli. Başka bir konuda yardımcı olabileceğim bir şey var mı?",
  // p33: Beden değişimi nasıl yapılır?
  "Merhaba! 😊 Beden değişimi için iki seçeneğiniz var: 1. **Online olarak:** Ürünü iade edip, istediğiniz yeni beden için yeni bir sipariş oluşturabilirsiniz. Bu şekilde daha hızlı işlem yapabilirsiniz. 2. **Mağazalarımızdan:** Faturanızla birlikte mağazalarımıza gelerek de beden değişimi yapabilirsiniz. Başka bir konuda yardımcı olabilir miyim? 🌟",
  // p34: Ürün kırık geldi ne yapmalıyım?
  "Üzücü bir durum, hemen yardımcı olayım! Eğer ürün hasarlı veya kırık geldiyse, şunları yapmalısınız: 📸 **Teslimattan itibaren 48 saat içinde:** - Kırık ürünün fotoğraflarını çekin - **destek@ornekmagaza.com** adresine fotoğraflarla birlikte yazın **İade kargo ücreti tamamen bize ait** olacak, hiçbir ücret ödemeyeceksiniz. 48 saat içinde fotoğraflarla birlikte e-posta göndermeniz önemli. Başka bir konuda yardımcı olabileceğim bir şey var mı?",
  // p35: İndirimli ürünler iade edilebilir mi?
  "Merhaba! 😊 Evet, indirimli ve kampanyalı ürünler de iade edilebilir. İade süreniz teslim tarihinden itibaren 14 gündür ve bu süre kampanyalı ürünler için de geçerlidir. Tabii ki iade için standart koşulların sağlanması gerekiyor: - Ürün kullanılmamış olmalı - Etiketi koparılmamış olmalı - Orijinal ambalajında olmalı - Faturanın aslı ürünle birlikte gönderilmeli Başka bir konuda yardımcı olabileceğim bir şey var mı? 😊",
]

Deno.test('isNoMatchAnswer: real answers with a polite sign-off are not no-match', () => {
  const msg = 'Üzgünüm, bu konuda yardımcı olamıyorum. Başka bir sorunuz var mı?'
  for (const answer of ANSWERED) assertEquals(isNoMatchAnswer(answer, msg), false, answer.slice(0, 40))
})

// Captures what would be embedded and what would be stored.
function fakes() {
  const embedded: string[] = []
  const saved: Record<string, unknown>[] = []
  const embed = (texts: string[]) => {
    embedded.push(...texts)
    return Promise.resolve(texts.map(() => [0.5]))
  }
  const client = {
    rpc: (_fn: string, args: Record<string, unknown>) => {
      saved.push(args)
      return Promise.resolve({ error: null })
    },
  } as unknown as SupabaseClient
  return { embedded, saved, embed, client }
}

Deno.test('recordUnanswered embeds the masked text, never the raw question', async () => {
  const f = fakes()
  const raw = 'Köpeğimle gelebilir miyim? Beni 0532 111 22 33\'ten arayın'
  // The retrieval embedding of the raw text must not be reused here.
  await recordUnanswered(f.client, 'bot', raw, [9, 9, 9], f.embed)
  assertEquals(f.embedded, ["Köpeğimle gelebilir miyim? Beni [telefon]'ten arayın"])
  assertEquals(f.saved[0].p_question, "Köpeğimle gelebilir miyim? Beni [telefon]'ten arayın")
  assertEquals(f.saved[0].p_embedding, [0.5])
})

Deno.test('recordUnanswered reuses the retrieval embedding only when nothing was masked', async () => {
  const f = fakes()
  await recordUnanswered(f.client, 'bot', '  Otopark var mı? ', [9, 9, 9], f.embed)
  assertEquals(f.embedded, [])
  assertEquals(f.saved[0].p_embedding, [9, 9, 9])
})

Deno.test('recordUnanswered still saves the question if embedding fails', async () => {
  const f = fakes()
  await recordUnanswered(f.client, 'bot', 'Otopark var mı?', undefined, () => Promise.reject(new Error('429')))
  assertEquals(f.saved[0], { p_bot_id: 'bot', p_question: 'Otopark var mı?', p_embedding: null })
})
