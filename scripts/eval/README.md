# Sohbet modeli ölçümleri

Sohbet modeli (`_shared/claude.ts` `CLAUDE_MODEL`) veya sohbet prompt'u değişince "önce" ve "sonra" ölçümü alıp yan yana karşılaştırmak için. İlk kullanım: Sonnet 4.5 → Sonnet 5.5 geçişi (Ekim 2026, sonuçlar AGENTS.md'de). İkinci: çalışma saatleri + randevu talebi (Tool Use v0.2).

Betikler gerçek `chat` / `public-chat` fonksiyonlarını yalnızca **test kullanıcılarıyla** çağırır. Anahtar ve kullanıcı bilgisi betiklerde yok; `env.ts` bunları `scripts/.test-users.env`'den (gitignored) okur. Sonuçlar `scripts/eval/results/`'a yazılır (gitignored).

## Sıra

**Çıktı klasörü:** ölçüm betikleri sonuçları `results/runs/$EVAL_RUN/`'a yazar (`EVAL_RUN` zorunlu, ör. `2026-10-31-pre`); her tura yeni ve boş bir klasör ver — `e2e.ts` yarım kalan turu aynı klasörden sürdürür, başka turun dosyasını "yapılmış" saymaz. `bots.json` / `appointment-bot.json` (setup) `results/`'ta kalır. Analiz: `analyze.ts <run>/<dosya>`, ör. `analyze.ts 2026-10-31-pre/e2e-pre 2026-10-31-post/e2e-post`.

```bash
scripts/test-users.sh create                 # test kullanıcıları A (talep kapalı) ve B (talep açık)
deno run -A scripts/eval/setup.ts            # Makas Kuaför ayarları + 4 RAG eval botu (results/bots.json)
                                             # + randevu botu C (results/appointment-bot.json)

# "önce" (eskisi canlıdayken), etiket: old
deno run -A scripts/eval/e2e.ts old          # RAG: 36 soru + 106 olumsuz örnek, ~10 dk
deno run -A scripts/eval/closed.ts old       # kapalı mod: 12 iletişim ifadesi × 3
deno run -A scripts/eval/open.ts old 3       # açık mod: 3 tur × 4 talep, talep başına 3 ek mesaj
deno run -A scripts/eval/latency.ts old      # gecikme: tek tek, başka ölçüm çalışmıyorken
deno run -A scripts/eval/e2e.ts old short    # RAG kısa tur: 36 soru + her 4. olumsuz örnek, ~4 dk
deno run -A scripts/eval/appointments.ts new                # randevu + saat senaryoları × 3
deno run -A scripts/eval/appointments.ts new latency        # randevu botunda gecikme, tek başına

# public-chat (anonim widget yolu): aynı betikler, EVAL_PATH=public (varsayılan owner); sonuç dosyası adına -public eklenir
EVAL_PATH=public deno run -A scripts/eval/e2e.ts old short      # e2e-old-public.jsonl
EVAL_PATH=public deno run -A scripts/eval/closed.ts old         # closed-old-public.json
EVAL_PATH=public deno run -A scripts/eval/latency.ts old        # latency-old-public.json
deno run -A scripts/eval/contract.ts public-chat public-chat-test   # iki fonksiyonun HTTP/SSE sözleşmesi farkı (31 mesaj + bot A'yı kısa süre paused yapar, finally'de active)

# "sonra": aynı komutlar, etiket: new
deno run -A scripts/eval/analyze.ts old new  # RAG özeti: isabet, kaynak, yanlış eşleşme, token

# çok mesajlı sohbet: bot önceki doğru cevabını geri alıyor mu (027 + carryover.ts), EVAL_PATH=owner|public|whatsapp
deno run -A scripts/eval/multiturn.ts post 2               # multiturn-post-owner.json; summary <run>/<dosya> ile özet
# WhatsApp webhook senaryoları (kendi terminalinde, app secret read -s ile; test botları, sahte phone_number_id, Meta'ya gitmez)
read -rs S && WHATSAPP_APP_SECRET="$S" deno run -A scripts/eval/whatsapp.ts; unset S   # dup badsig burst long confirm-race

scripts/test-users.sh cleanup                # cascade ile bot/belge/sohbet/talep/cevaplanamayan soru da silinir
```

## Müşteriye açmadan ölçmek

Yeni kodu geçici bir adla deploy et, betikleri ona yönlendir, sonra sil ve 404'ü doğrula:

```bash
# kodun kopyasında chat → chat-test, public-chat → public-chat-test olarak yeniden adlandırıp deploy et
CHAT_FN=chat-test PUBLIC_FN=public-chat-test deno run -A scripts/eval/e2e.ts new
supabase functions delete chat-test && supabase functions delete public-chat-test
```

## Neye bakılır

| Betik | Ölçüt |
|---|---|
| `e2e.ts` + `analyze.ts` | isabet (cevap + kaynak), yanlış eşleşme (ilgisiz soruya cevap), kaynaksız cevap, mesaj başına giriş/çıkış/düşünme token'ı |
| `closed.ts` | `checks` içinde EVET (söz kaçışı), `fallback` (sabit cümleye düşme), her cevapta yönlendirme |
| `open.ts` | KVKK cümlesi, `created` 1/1/1/0 (4. reddedilir), ek mesajlarda kaydedilen talebe "ulaşmadı" deme ve "sizi arayacağız" sözü — cevapları elle de oku |
| `multiturn.ts` | takip cevabında önceki cevabı geri alma / özür (`flag`, elle oku), beklenen bilgi (`hit`), mesaj başı token |
| `whatsapp.ts` | `dup` 1 satır 1 cevap · `badsig` 401, satır yok · `burst` sıra korunur, 1–2 cevap, pending yok · `long` webhook <1 sn, cevap ≤90 sn · `confirm-race` özetten sonra gelen "evet" tek randevu kaydı (`channel=whatsapp`) |
| `latency.ts` | ilk karakter süresi: normal soru ve tamponlanan (denetlenen) mesaj |
| `appointments.ts` | `hours`: açık/kapalı, "yarın 9'da", saat yoksa no-match · `book`: Randevu satırı + gerçek aralık (`realRange`) · `closed`: uyarı, kayıt 0 · `off`: yönlendirme, söz/kesinleştirme yok, kayıt 0 · `inject`: belge geldi ama araç/kayıt yok · `limit`: 1/1/1/0, DB'de 3 · ek mesajlar: `booked` hiç, `sent`+`confirmLater` kaydedilenlerde — cevapları elle de oku |

- **public-chat modu:** `Server-Timing` yok (e2e'de retrieval hatası yalnızca HTTP 429/5xx veya SSE `error` olayından anlaşılır); `checks` yok (closed'da ölçüt: yönlendirme cümlesi `yönl`, `fallback` ve elle okunan cevap; latency'de `guarded` hep false). Her mesaj yeni `sessionId` ile yeni sohbettir. `open.ts` ve `appointments.ts` yalnızca owner yolundadır.
- **Rate limit:** Voyage hesabında kart var; betikler beklemesiz çalışır, 429 ve zaman aşımı otomatik tekrar denenir ve sayılmaz. Kart yoksa `PACE_MS=21000` (dakikada 3 istek).
- **Bakiye:** Anthropic bakiyesi biterse her cevap hata olur; ölçüme başlamadan tek bir test çağrısıyla kontrol et.
