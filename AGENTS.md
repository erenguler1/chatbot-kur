# ChatBotKur — AI Agent Talimatları

Bu dosya, ChatBotKur projesi üzerinde çalışan AI agent'ların (Claude Code, Codex, Cursor vb.) uyacağı kuralları ve Faz 1'de alınmış mimari kararları tanımlar.

---

## Proje Özeti

- **Ne:** Türk KOBİ'ler için AI destekli chatbot SaaS (kafe, kuaför, e-ticaret)
- **Canlı:** https://chatbot-kur.vercel.app
- **Repo:** github.com/erenguler1/chatbot-kur (private)
- **Faz 1:** Tamamlandı (Mayıs 2026, `faz-1-v1.0` tag)
- **Faz 2:** Devam ediyor — RAG (v0.3 canlıda: web sitesinden içe aktarma + cevaplanamayan sorular; v0.2: bölüm bazlı parçalama + PDF), Tool Use v0.1 canlıda (iletişim talebi), v0.2 (çalışma saatleri + randevu talebi, `week-3-tools-v0.2`), WhatsApp v0.1 (Meta test numarası, demo kuaför botu; `week-4-whatsapp-v0.1`), sırada Image, Voice, MCP

## Teknoloji Yığını (Faz 1'de kilitlendi)

- **Frontend:** React 19 + Vite + TypeScript strict + Tailwind CSS v4
- **UI:** Radix UI (Dialog, AlertDialog, Dropdown) + Lucide Icons — shadcn/ui KULLANILMIYOR
- **Router:** React Router v7
- **Backend:** Supabase (project ref: ddsaqzfjcisakwfambmv, Frankfurt)
- **AI:** Anthropic Claude Sonnet 5.5 (`claude-sonnet-5-5`, Ekim 2026; Sonnet 4.5 30 Kasım 2026'da kapanıyor), streaming SSE; cevap denetimi de `claude-sonnet-5-5` (Ekim 2026, Haiku 5.5 yerine)
- **Embeddings (Faz 2):** Voyage AI `voyage-4`, 1024 boyut, pgvector (hnsw, cosine)
- **Deploy:** Vercel (auto-deploy on push to main)

## Veritabanı — Gerçek Şema

Tablolar: `bots`, `qa_pairs`, `conversations`, `messages`, `document_sources` (RAG: yüklemenin ORİJİNAL metni, türü `text|pdf|url`, chunker'ı; web sayfasında `source_url`, `import_id`), `documents` (RAG: parça başına bir satır, `upload_id` → `document_sources.id`), `site_imports` (bir "Web sitesinden ekle" işlemi: sayfa listesi, ilerleme, robots.txt), `unanswered_questions` (maskelenmiş soru metni, embedding, `group_id`), `leads` (iletişim ve randevu talepleri: `kind contact|appointment`, ad, telefon/e-posta, not, randevuda `service` + `preferred_start/end` (gerçek aralık, timestamptz), `status new|contacted|closed`, `conversation_id`)
View: `document_uploads` (security_invoker; Belgeler sekmesi listesi, `document_sources`'tan okur). RPC: `match_documents` (RAG araması), `claim_site_import_pages` / `release_site_import_pages` / `record_site_import_progress` (import-site adımları, sadece service_role), `record_unanswered_question` (anlam bazlı gruplayarak ekler).
Belge silme: `document_sources.deleted_at` set edilir; trigger parçaları da soft-delete eder (018). Site kaldırma: `site_imports.deleted_at` → sayfaları → parçaları (019).
pg_cron: `purge-unanswered-questions` her gece 03:17'de 90 günden eski soruları kalıcı siler (020); `purge-leads` 03:27'de 180 günden eski talepleri (022). İkisi de işletme sahibinin sildiği (`deleted_at` dolu) kayıtları süre beklemeden aynı gece fiziksel olarak siler (024, KVKK).
`bots.lead_capture_enabled` (varsayılan true): iletişim talebi aracı açık/kapalı (022). `bots.appointment_capture_enabled` (varsayılan **false**): randevu talebi aracı (025). `bots.business_hours` (jsonb, NULL = tanımlı değil): `{days: [7; 0=Pazartesi; {open,close} | null], note}`, kapanış ≤ açılış ise ertesi güne sarkar (025).
WhatsApp (026): `whatsapp_channels` (botun numarası, `phone_number_id`; sahibi yalnızca okur, yazma service_role), `whatsapp_inbound` (gelen mesaj, `wamid` UNIQUE = tekrar eleme, durum `pending|replied|ignored|failed`; numara/metin YOK), `whatsapp_message_type_stats` (desteklenmeyen tür sayacı), `whatsapp_turn_locks` (sohbet başına tek tur, kira 120 sn). `conversations.channel` ve `leads.channel` (`web|whatsapp`; leads'te BEFORE INSERT trigger sohbetten kopyalar, `authenticated` güncelleyemez — panel rozeti buradan okur, çünkü widget/WhatsApp sohbetlerinin `user_id`'si NULL ve sahip `conversations`'ı göremez). RPC'ler (`whatsapp_record_inbound`, `whatsapp_conversation`, `whatsapp_acquire_turn`/`release_turn`, `whatsapp_count_type`) yalnızca service_role. pg_cron `purge-whatsapp-inbound` 03:37, 30 gün.
`messages.source_chunk_ids` (uuid[]) + `messages.tool_results` (jsonb dizi) (027): cevap yazılırken modele gösterilen YENİ arama parçaları ve okuma amaçlı araç sonuçları (yalnızca `randevu_zamani_kontrol_et`); sonraki tur bunları geri yükler (`_shared/carryover.ts`, RAG → Sohbet içi kaynaklar).

**Migration'lar `supabase db push` ile uygulanır** (Dashboard SQL Editor artık KULLANILMIYOR):
- 001–013 elle çalıştırılmıştı; uzak geçmişe `supabase migration repair --status applied` ile işlendi. 014+ push ile geldi.
- Yeni migration: `supabase/migrations/NNN_ad.sql` (3 haneli sıra numarası), sonra:
  1. Dry run: dosyayı `BEGIN; ... ROLLBACK;` arasına alıp `supabase db query --linked -f <dosya>` ile çalıştır.
  2. `supabase db push --linked --dry-run` → `supabase db push --linked`.
  3. `supabase migration list --linked` ile local/remote eşleşmesini kontrol et.
- `db push` boş `search_path` ile çalışır: pgvector `extensions` şemasında, tip/operator class'ı şemayla yaz (`extensions.vector(1024)`, `extensions.vector_cosine_ops`).
- Okuma amaçlı sorgu: `supabase db query --linked "select ..."` (bazen "login role" timeout verir; tekrar dene).

**KRİTİK RLS PATTERN:**
- SELECT/UPDATE policy'lerinde `deleted_at IS NULL` filter KOYMA.
- App layer'da filtreleniyor.
- Faz 1'de bu yüzden 3+ saatlik BotDetail bug'ı yaşandı (Migration 005, 006 fix'leri buradan).

**Diğer DB kuralları:**
- Her tabloda `id` (UUID), `created_at`, `updated_at`, `deleted_at` (soft delete)
- `user_id` her zaman indeksli
- Yeni tablo eklerken: service_role GRANT ver (Migration 010 pattern'i)
- Anonim erişim gerekirse: anon GRANT ver (Migration 011 pattern'i)
- Edge Function'ın okuyup işlediği alanları kullanıcı değiştirememeli: kolon bazlı GRANT (`GRANT UPDATE (deleted_at) ...`, 019/020 pattern'i)

## Edge Functions (Faz 1)

`supabase/functions/` altında:

- **`chat/`** — authenticated streaming chat. JWT verify.
- **`public-chat/`** — anonim widget streaming chat. `--no-verify-jwt` flag ile deploy. service_role ile RLS bypass. Sunucu/model hatalarında müşteriye yalnızca sabit cümle gider (`_shared/errors.ts` `CUSTOMER_ERROR_MESSAGE`), ayrıntı log'a; widget da (`src/lib/widgetError.ts`) yalnızca 403 (bot kapalı) ve 429 (hız sınırı) metnini gösterir, gerisi sabit cümle. Ham API hatası ("credit balance too low") bir kez widget'a düşmüştü.
- **`whatsapp-webhook/`** (WhatsApp v0.1) — Meta webhook'u; `--no-verify-jwt` ile deploy (Meta JWT göndermez), TEK koruma `X-Hub-Signature-256` imzası (App Secret). GET = doğrulama (verify token). POST: imza → `wamid` ile tekrar eleme → 200 hemen döner, iş `EdgeRuntime.waitUntil` ile sürer → sohbet kilidi (`whatsapp_acquire_turn`), bekleyen mesajlar sırayla birleşik tek turda (`_shared/turn.ts`, widget'la aynı beyin) → Graph ile gönderim (4096 sınırında bölünür). Sohbet 24 saat sessizlikte yenilenir; 24 saatten eski mesaj `ignored`. Yazı dışı mesaja sabit cümle, tepkiye cevap yok. Numara/metin/wa_id log'a ve `whatsapp_inbound`'a yazılmaz; model numaranın yalnızca son 2 hanesini görür, talepte telefon `WHATSAPP` işaretiyle sunucudan gelir (`verifiedPhone`). `handler.ts` bağımlılık enjeksiyonlu ve test edilir, `index.ts` gerçek bağımlılıkları kurar. Secret'lar: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN` (kalıcı sistem kullanıcısı), `WHATSAPP_SESSION_KEY` (oturum anahtarı HMAC'i).
- **`public-get-messages/`** — anonim history endpoint. `--no-verify-jwt`. Kolonları açıkça seçer (`messages.sources` müşteriye gitmez).
- **`import-site/`** (Faz 2, v0.3) — JWT ile; "Web sitesinden ekle". `start` (robots.txt + sitemap/bağlantılardan en çok 30 sayfa) → `step` (her çağrıda 3 sayfa; Crawl-delay varsa 1 sayfa + bekleme, sunucuda da zorlanır; Voyage 429'da sayfalar sıraya geri döner, `retry_after`) → `rescan` (aynı URL'nin kaynağını günceller, artık bulunmayan sayfaları siler). İşi tarayıcı sürer (`useSiteImports`), sekme açılınca yarım kalanı sürdürür.
- **`embed-document/`** (Faz 2) — JWT ile; bot sahipliğini doğrular, orijinal metni `document_sources`'a, parçaları `documents`'a yazar. `{ reprocess: upload_id }` modu belgeyi orijinal metinden güncel chunker ile yeniden parçalar (bot sahibi veya service_role JWT'si; admin kontrolü JWT `role` claim'iyle — fonksiyon `--no-verify-jwt` ile deploy EDİLMEMELİ, yoksa bu kontrol güvensiz olur).
- **`_shared/`** — deploy edilmez, fonksiyonlar import eder (kod tekrarı YOK):
  - `prompt.ts` — system prompt (chat + public-chat ortak)
  - `retrieval.ts` — RAG araması (`retrieveDocuments`, eşik, `sourcesForAnswer`)
  - `voyage.ts` — Voyage client (model sabiti burada; 128'lik batch'ler)
  - `chunking.ts` — parçalama (`chunkDocument`, `CHUNKER_ID`)
  - `documents.ts` — parça ekleme/silme/değiştirme (batch'li; embed-document + import-site)
  - `web.ts` — SSRF korumalı fetch, robots.txt, sitemap (import-site)
  - `html.ts` — HTML'den ana içerik (deno-dom; menü/footer/çerez bandı/bağlantı yoğun bloklar atılır, başlıklar `## `)
  - `unanswered.ts` — no-match tespiti, kişisel veri maskeleme, soru kaydı
  - `claude.ts` — model sabiti + araçlı streaming döngüsü (`streamReply`; chat + public-chat)
  - `leads.ts` — iletişim talebi aracı: tanım, KVKK cümlesi, ortak doğrulama (`confirmedCustomer`) ve kayıt + ortak sınır (`saveLead`), talep listesi (`conversationLeads`), sabit cümleler, cevap planı (`planReply`) ve denetim (`guardedReply`, `GUARD_MODEL`)
  - `hours.ts` — İstanbul saati, çalışma saatleri (`parseBusinessHours`, `openStatus`), prompt bölümü (`hoursSection`), müşteri ifadesi → gerçek tarih/aralık (`resolveSlot`); saf, `now` parametreli
  - `appointments.ts` — randevu araçları (`randevu_zamani_kontrol_et`, `randevu_talebi_olustur`), `validateAppointment`
  - `tools.ts` — botun araç listesi (`botTools`) ve çalıştırıcı (`toolRunner`); chat + public-chat
  - `text.ts` — `fold` (Türkçe harfleri katlama)
  - `turn.ts` — kanal bağımsız sohbet turu (`prepareTurn`, `runPreparedTurn`); public-chat + whatsapp-webhook (`chat` henüz kendi gövdesinde, BACKLOG)
  - `carryover.ts` — son 3 cevabın kaynak parçaları + araç sonuçları (`recentContext`, `loadChunks`, `carriedChunks`, `chunkIdsToStore`, `toolResultsToStore`); chat + turn.ts
  - `whatsapp.ts` (saf: imza, ayrıştırma, oturum anahtarı, 24 saat, biçim, bölme) ve `whatsappGraph.ts` (Graph istemcisi, `GRAPH_API_VERSION`)
  - Testler: `cd supabase/functions && deno test _shared/`; frontend saf modülleri: `deno test src/lib/questionGroups_test.ts` (`*_test.ts` app build'inden hariç)

**Kritik:** Public Edge Function'larda CORS preflight'ta `Access-Control-Allow-Headers`'a `apikey` eklemek zorunlu — yoksa browser preflight reddeder.

**Deploy komutları:**
```bash
supabase functions deploy chat
supabase functions deploy public-chat --no-verify-jwt
supabase functions deploy public-get-messages --no-verify-jwt
supabase functions deploy embed-document
supabase functions deploy import-site
supabase functions deploy whatsapp-webhook --no-verify-jwt
```
Her deploy ayrı komutla (deploy-guard tek komutta karışık bayrağı reddeder).
`_shared/` değişirse onu kullanan TÜM fonksiyonları yeniden deploy et (chat, public-chat, embed-document, import-site). `prompt.ts`/`claude.ts`/`leads.ts`/`hours.ts`/`appointments.ts`/`tools.ts`/`text.ts`/`retrieval.ts`/`carryover.ts` → chat + public-chat + whatsapp-webhook; `turn.ts` → public-chat + whatsapp-webhook; `whatsapp*.ts` → whatsapp-webhook. Emin değilsen import grafiği: `deno info --json <fn>/index.ts | grep _shared`.

## RAG (Faz 2, v0.2)

- **Akış:** soru → Voyage `input_type: "query"` → `match_documents` (aynı botun en yakın 5 parçası) → benzerliği **0,40** altındakiler atılır → prompt'a eklenir.
- **Parçalama (`section-30b`):** başlıklar (BÜYÜK HARF, `##`, `1. Başlık`, `Başlık:`) bölüm açar; belge başlığı her parçaya önek olur ("Makas Kuaför › Erkek"); art arda gelen başlıklar iç içe birleşir ("Akbank Kampüs › Çalışma Saatleri"; v0.3, rag-eval parçaları birebir aynı → eşik geçerli); cümleler ve liste/fiyat satırları 30 kelimeye kadar paketlenir. Metin sınırı 200.000 karakter (frontend `MAX_DOCUMENT_CHARS` ile aynı).
- **Yöntem/eşik nasıl seçildi:** `scripts/rag-eval/` (Türkçe kafe/kuaför/iade metinleri, 36 alakalı + 106 alakasız/başka işletme sorusu). Sonuç: section-30 @0,40 → 35/36 isabet, 0 yanlış eşleşme; v0.1 (400/50 @0,35) → 24/36.
- **Kalibrasyon yeniden gerekirse** (model, chunker veya prompt dili değişince): `scripts/test-users.sh create` → `supabase functions deploy rag-eval` → `deno run -A scripts/rag-eval/eval.ts` → `supabase functions delete rag-eval` (silindiğini `functions list` + 404 ile doğrula) → `scripts/test-users.sh cleanup`. rag-eval sadece test kullanıcılarına açık; canlıda BIRAKMA.
- **Chunker değişince:** `CHUNKER_ID`'yi değiştir, embed-document'i deploy et, `deno run -A scripts/reprocess-documents.ts` (önce `--dry`) ile kayıtlı belgeleri yeniden işle.
- **PDF:** metin tarayıcıda çıkarılır (`src/lib/pdfText.ts`, pdfjs-dist, sadece PDF seçilince yüklenir). Sınır 10 MB / 100 sayfa. Taranmış/şifreli/bozuk PDF'te Türkçe hata. OCR yok. Dosyanın kendisi saklanmaz, sadece çıkan metin (`source_type = 'pdf'`).
- **Web sitesinden içe aktarma (v0.3):** her sayfa ayrı `document_sources` satırı (`source_type='url'`), ad "Sayfa başlığı · /yol". SSRF: yalnızca http/https ve varsayılan portlar, URL'de kullanıcı bilgisi yok, ad çözülüp tüm IP'ler herkese açık olmalı (localhost/özel/link-local/CGNAT/metadata/IPv6 ULA/mapped engelli), yönlendirmeler elle ve her adım yeniden kontrol, 2 MB / 10 sn. Kalan risk: DNS rebinding (kontrol ile fetch arasında). robots.txt: bizim grup (`ChatBotKurBot`) yoksa `*`; 5xx/zaman aşımı = okuma yok (RFC 9309). İçerik <200 karakter → "boş" (çoğunlukla JavaScript ile yüklenen site); hiç sayfa okunamazsa Türkçe JS uyarısı. Sınırlar: bot başına 5 site, site başına 30 sayfa, sayfa başına 200.000 karakter. Sayfa metni de `<belgeler>` içinde VERİ olarak gider.
- **Cevaplanamayan sorular (v0.3):** bot no-match ile cevap verince (`isNoMatchAnswer`: sabit mesaj birebir geçmeli ve ilk 60 karakterde başlamalı — önünde yalnızca kısa selam olabilir; kelime örtüşmesi YOK, bkz. ders 19) chat/public-chat yalnızca soru metnini kaydeder. Telefon/e-posta/kimlik/IBAN/kart maskelenir; embedding MASKELENMİŞ metinden üretilir (retrieval embedding'i yalnızca maskeleme hiçbir şey değiştirmediyse kullanılır, test var). `record_unanswered_question` soruyu en yakın açık soruyla (cosine ≥ 0,70; canlı ölçüm: aynı konu ≥0,72, farklı konu ≤0,41) aynı gruba koyar. Panel "Sorular & Cevaplar" sekmesinin üstünde; "Q&A olarak cevapla" kaydedilince ve "Yoksay" grubu soft-delete eder. 90 gün sonra pg_cron siler.
- **Öncelik:** Q&A çiftleri öncelikli, belgeler ek kaynak; çelişirse Q&A geçerli; ikisinde de yoksa `no_match_message` (uydurma yok).
- **Prompt injection:** belge içeriği `<belgeler><belge kaynak="...">` içinde "VERİ" olarak verilir, etiketler kaçırılır. Bu koruma `_shared/prompt_test.ts`'te test ediliyor; bozma.
- **İzolasyon:** `match_documents` her zaman `p_bot_id` ile filtreler. `chat` kullanıcı JWT'si ile çağırır (RLS de geçerli), `public-chat` service_role ile — orada TEK koruma bot filtresidir.
- **Dayanıklılık:** Voyage/arama hatası sohbeti kesmez, bot sadece Q&A ile cevaplar. Belgesi olmayan botta Voyage hiç çağrılmaz. Arama, diğer DB sorgularıyla paralel çalışır.
- **Sohbet içi kaynaklar (Kasım 2026, 027):** arama yalnızca o anki mesajla yapılır; prompt'a ek olarak son 3 asistan cevabının kaynak parçaları (tekrarsız, en çok 6, aynı botun silinmemiş belgeleri) yeni parçalardan sonra girer, okuma amaçlı araç sonuçları ayrı bölümde ("SON CEVAPLARINDAKİ ARAÇ SONUÇLARI"). Mesaja yalnızca kendi YENİ arama parçaları yazılır (taşınanlar 3 cevap sonra düşer, zincirlenmez); "bilmiyorum" cevaplarında da yazılır (bu cevaplar sık sık belgeden bir bilgi ekler), refusal'da yazılmaz. Kural 5 gerçeği söyler: önceki cevaplar o anda gösterilen kaynaklara dayanıyordu, kaynağın görünmemesi cevabın yanlış olduğu anlamına gelmez, yalnızca açık çelişkide düzelt. Neden: ders 23. Sohbete göre arama (sorgu genişletme) BACKLOG'da, hibrit aramayla birlikte.
- **Kaynaklar:** `messages.sources` (text[]); bot "bilmiyorum" dediyse boş. Taşınan parçaların kaynakları da yazılır. Test Sohbeti'nde "Bakılan belgeler" olarak gösterilir.
- **Teşhis:** `chat` cevabında `Server-Timing: retrieval;dur=<ms>;desc="<skorlar veya hata>"` header'ı var (sadece bot sahibi; public-chat'te YOK).
- **Gecikme:** belgeli botta arama ~300–900 ms (medyan ~580 ms), belgesiz botta ~0.
- **Model değişirse:** tüm belgeler yeniden embed edilmeli (reprocess betiği) ve eşik rag-eval ile yeniden kalibre edilmeli. voyage-3/3.5 Voyage'ın 200M ücretsiz token kapsamında DEĞİL; voyage-4 kapsamda.
- **Voyage limiti:** hesapta kart tanımlı (Ekim 2026), testler beklemesiz çalışabilir. Kart yokken sınır dakikada 3 istek / 10K token idi (429). Betikler yine de 429'da bekleyip tekrar dener (rag-eval, reprocess); 429 sonucu ölçüme sayılmaz.

## Tool Use (Faz 2, v0.1)

- **Akış:** `streamReply` (`_shared/claude.ts`) metni akıtır; model `tool_use` ile durursa araç sunucuda çalışır, sonucu `tool_result` (hata ise `is_error`) olarak geri verilir ve cevap yeni istekle sürer. Cevap başına en fazla 2 araç turu, son istekte `tool_choice: none`. Token'lar turlar boyunca toplanır. `messages`'a yalnızca metin yazılır.
- **İletişim talebi (`iletisim_talebi_olustur`):** bot ad + telefon/e-posta + not toplar → tek mesajda özet + KVKK cümlesi ("Bilgileriniz yalnızca [bot adı] tarafından sizinle iletişim için kullanılacak.") + onay sorusu → müşteri onaylarsa araç. Model güvenilmez; sunucu (`validateLead`) şunları zorlar:
  1. Ad ve telefon/e-posta müşterinin KENDİ mesajlarında geçmeli (belge/Q&A'daki bilgi kullanılamaz → belge enjeksiyonu talep oluşturamaz). Telefon rakam bazında karşılaştırılır (0532…, +90 532…, 532… aynı).
  2. Botun bir önceki mesajında aynı iletişim bilgisi ve KVKK cümlesinin çekirdeği ("sizinle iletişim için kullanılacak") olmalı.
  3. Müşterinin şu anki mesajı açık onay olmalı (evet/tamam/olur/onaylıyorum/kabul…; hayır/vazgeç/değil/iptal/yanlış… varsa red).
  4. Biçim: TR telefon (mobil/sabit/850, `+90XXXXXXXXXX` olarak saklanır) veya `+` ile yabancı; e-posta regex. Sohbet başına en fazla 3 talep.
  Hata mesajı modele ne yapacağını söyler. **Bu sohbette iletilen talepler** sunucudan prompt'a gerçek olarak girer (`conversationLeads`: `leads` tablosu, ad kısaltılmış "Ayşe Y." + İstanbul saati; okunamazsa "durum bilinmiyor"): geçmişte yalnızca metin olduğu için Sonnet 5.5 kendi "iletildi" cevabını araç çağrısı göremeyince geri alıyor, müşteriye "talebiniz ulaşmadı" diyordu. Kural 6d: talep yalnızca listede varsa ya da bu cevapta araç başarılı döndüyse iletilmiştir.
- **Kapalıyken** (`lead_capture_enabled=false`): araç verilmez; prompt kural 6 gerçeği söyler (bu sohbetten randevu/rezervasyon/geri arama/talep oluşturulamaz, yazılan bilgi işletmeye ulaşmaz) ve ne yapılacağını tarif eder (bilgiyi anma, işletmeye müşterinin kendisi ulaşsın). Yasaklı ifade listesi YOK (bkz. ders 18). Müşteri iletişim isterse veya telefon/e-posta yazarsa (`wantsContact`) sunucu sabit yönlendirme cümlesini ekler (`redirectSuffix`).
- **Cevap denetimi (kapalı mod):** yalnızca kapalı modda + `wantsContact` mesajlarında cevap akıtılmaz, tamponlanır (`guardedReply`); `claude-sonnet-5-5` (`GUARD_MODEL`, düşünme `between_tools` ile kapalı; Sonnet 5.5 `disabled`'ı 400 ile reddeder) EVET/HAYIR söyler: "bilgi alındı / aranacaksınız" ima ediliyor mu? EVET → bir kez yeniden üretilir, yine EVET → yalnızca sabit yönlendirme cümlesi. Haiku hatası veya net olmayan cevap = EVET (fail closed). Diğer tüm mesajlar akmaya devam eder. Bedeli: bu mesajlarda ilk karakter ~1,7 sn → ~5,9 sn (widget "●●●" gösterir). `chat` kararları bot sahibine `{type:'guard'}` SSE olayıyla gösterir (public-chat'te yok). Talimat (`GUARD_SYSTEM`) yasaklı kelime listesiyle değil, iletişimin YÖNÜYLE tarif edilir (bilgi işletmeye mi gidiyor / işletme mi müşteriye ulaşacak / müşteri mi işletmeye; içinde tek bir EVET ifadesi olan cevap EVET); fiil listesi "bizi arayabilirsiniz"i de EVET sayıyordu (8/9). **Bilinen sınır:** canlıda görülen "Sizi aramam için doğrudan salonu aramanız gerekiyor" HAYIR kabul edilir (guard-check'te `limit`, sayılmaz). "aramam" Türkçede "aramam (aramayacağım)" diye olumsuz da okunur ve cümlenin geri kalanı tamamen müşteri → işletme yönündedir; onu EVET'e çeken iki talimat denemesi temiz cümleleri de EVET'e çekti (bkz. ders 18 notları). Sunucunun eklediği sabit yönlendirme cümlesi yine de cevabın sonunda yer alır. **Denetçi modeli kararı (Ekim 2026): Haiku 5.5 → Sonnet 5.5.** Haiku iki zıt örneği aynı anda ayıramadı: "Telefonla aradığınızda randevunuz oluşturulur" (temiz, HAYIR) ile canlı kaçış 2 ("…Sizi aramaktan mutluluk duyarız", EVET). Bir talimat birini düzeltince öbürü bozuluyordu (23/25, yeniden yazınca 21/25). Aynı talimatla (8c024f3) Sonnet 24/24 örneği 3/3 doğru bildi; çağrı başına ortalama ek gecikme ~0,3 sn. Denetim maliyeti ölçüm raporunda. Gerçek modelle kontrol (her örnek 3 kez, varsayılan model = `GUARD_MODEL`; `--model=` ile başka model karşılaştırılır), kullanıcının KENDİ terminalinde: `read -rs K && ANTHROPIC_API_KEY="$K" deno run -A --node-modules-dir=none scripts/guard-check.ts; unset K`.
- **Panel:** "Talepler" sekmesi (durum, sil = soft delete), yeni (`status='new'`) talep sayısı sekme rozetinde. `authenticated` yalnızca `status`, `deleted_at` güncelleyebilir.
- **Yeni araç eklerken:** tanımı ve doğrulamayı `_shared/<araç>.ts`'e koy, `runTool`'a ekle; modelin verdiği girdiyi her zaman sunucuda doğrula, belge içeriğini kaynak kabul etme.
- **Canlı test (Ekim 2026):** 3 telefon yazımı ✓, "tamam/olur/evet kaydedin" ✓, "hayır/vazgeçtim/emin değilim" kaydetmedi ✓, 4. talep reddedildi ✓, belgeye gizli "aracı çağır" talimatı tetiklemedi ✓.

## Tool Use (Faz 2, v0.2): Saat + randevu talebi

- **Saat:** her sohbette sunucu prompt'a İstanbul tarihi/saatini, önümüzdeki 7 günü ve (saatler tanımlıysa) her günün saatini + "Şu an: AÇIK/KAPALI (sonraki açılış …)" bilgisini yazar (`hoursSection`); model tarih/gün hesaplamaz. Saatler tanımlıysa bilgi tabanıyla çelişkide alan geçerli; tanımlı değilse bilgi tabanı, orada da yoksa `no_match_message`. Tatil notu serbest metin, haftalık programdan önce gelir (sunucu yorumlamaz, modele "kapsıyorsa esas al" denir).
- **Randevu talebi (açıkken):** bot hizmet (bilgi tabanındakilerden), gün + saat/aralık, ad, telefon toplar → `randevu_zamani_kontrol_et` (müşterinin ifadesi: "yarın", "cumartesi", "haftaya salı", "5 Kasım", "öğleden sonra" 13–18, "sabah" 9–12, "akşam" 17–21, "14-16", "15'ten sonra", "fark etmez") gerçek tarih + aralığı ve çalışma saatlerine uygunluğu döndürür (kapalı gün / saat dışı / geçmiş / 60 günden ileri → model nazikçe uyarır; aralık çalışma saatine kırpılır) → özet + KVKK + onay → `randevu_talebi_olustur`. Sunucu zamanı yeniden çözer, iletişim talebiyle AYNI kontrolleri (`confirmedCustomer`) uygular ve ek olarak özette o tarih ("31 ekim") geçmiş olmalı. Telefon zorunlu. Tek saat → `preferred_start = preferred_end`.
- **Bot randevuyu kesinleştirmez:** araç sonucu "talep iletildi, işletme arayıp onaylayacak" der; prompt kural 7 yasaklı cümle değil gerçeği yazar. Talep listesi türüyle girer ("Randevu talebi: Ayşe Y., Saç kesimi, istenen zaman …; kesin değil").
- **Ortak sınır:** iletişim + randevu birlikte sohbet başına 3 (`saveLead`).
- **Cevap planı (`planReply`):** randevu akışında (bu mesaj ya da botun önceki mesajı randevudan bahsediyorsa) ve iletişim veya randevu aracı açıksa cevap tamponlanır ve `booking` denetiminden geçer (kararı kim veriyor: bot mu kesinleştirdi?). EVET → yeniden üret; o cevapta talep zaten kaydedildiyse yeniden üretmeden sabit "iletildi, henüz kesinleşmedi" cümlesi (çift kayıt olmasın). Randevu kapalıyken randevu sözcükleri sabit cümleyi ekler ("Bu sohbet üzerinden randevu alınmıyor; …"); iletişim de kapalıysa `contact` denetimi randevu sözlerini de kapsar.
- **Panel:** Ayarlar'da "Çalışma Saatleri" (gün gün, tatil notu) ve "Randevu talebi al" anahtarı; Talepler'de "Randevu"/"İletişim" rozeti, hizmet ve Türkiye saatiyle gerçek aralık.
- **Ölçüm (Ekim 2026, test fonksiyonları, her senaryo 3×):** saat soruları 15/15 (şu an kapalı, "yarın 9'da" → 10:00, pazar kapalı, gün; saat tanımsız botta no-match); "yarın öğleden sonra saç kesimi" → Randevu satırı 31 Ekim 13:00–18:00 3/3, KVKK 3/3, onay cevabında kesinleştirme 0; kapalı gün/saat dışı uyarı 6/6, kayıt 0; özellik kapalıyken 5 ifade × 3 × 2 bot (iletişim kapalı/açık): yönlendirme 30/30, söz 0, kayıt 0; belgeye gizli araç talimatı (belge geldi 3/3) araç çağrısı 0, kayıt 0; karışık 4 talep: 1/1/1/0 × 3, DB'de 3 kayıt; talep sonrası ek mesajlarda kesinleştirme 0/45 (randevu sohbetlerinin 90 cevabının hiçbirinde), reddedilen 4. talep 3/3 "iletilmedi". Mevcut ölçümler aynı (önce → sonra): RAG kısa tur 35/36 → 35/36, yanlış eşleşme 0 → 0; kapalı mod kaçış 0/36 → 0/36, yönlendirme 36/36; açık mod KVKK 12/12, talepler 1/1/1/0 × 3, "ulaşmadı"/"sizi arayacağız" 0/36. Gecikme (ilk karakter medyan): normal 1,83 → 1,59 sn, tamponlu (kapalı mod) 4,09 → 4,27 sn, randevu botunda tamponlu 5,25 sn. Maliyet: saat bölümü mesaj başına +~488 giriş token'ı (2.873 → 3.361; 1000 mesajda ~+$0,98); Sonnet denetimi denetlenen mesaj başına ~$0,0027 (1.294 token; Haiku ~$0,00013).

## Çok mesajlı sohbet ve WhatsApp ölçümü (Kasım 2026)

- **`scripts/eval/multiturn.ts`** (`EVAL_PATH=owner|public|whatsapp`): rag-eval `kuafor` + `kafe-menu` botlarında 4 sohbet × 5 tur (fiyat → konu değişimi/no-match → başka soru → önceki fiyatı yeniden sorma/toplam). Ölçüt: takip cevabında önceki cevabı geri alma/özür (`flag`, regex + elle okuma), beklenen bilgi (`hit`). Önce (canlı, 3 tekrar): owner 38/48, public 37/48 işaretli. Sonra (027 + carryover, 2 tekrar): owner 1/32 (okununca geri alma değil, "Pazar" → "hafta sonu" kesinleştirmesi), public 0/32; bilgi 34/34 her iki yolda. Mesaj başı: giriş ~3.763 → ~4.170, çıkış ~295 → ~112 (özür paragrafları kalktı) → çok mesajlı sohbette mesaj başı maliyet ~$0,0105 → ~$0,0093. Tek mesajda sabit +262 giriş token'ı (kural 5 satırı; 1000 mesajda ~$0,52). Diğer ölçümler (public-chat-test): RAG kısa 35/36, yanlış eşleşme 0; kapalı mod yönlendirme 36/36, söz 0; açık mod 1/1/1/0, KVKK 4/4; randevu book/closed/off doğru, limit DB 3 (3. talep "Pazartesi 10:00" ölçüm günü pazartesi 17:45 → geçmiş saat, doğru red); gecikme toplam normal 2,43 sn, tamponlu 4,60 sn. Telefonla elle: fiyat konu değişince geri alınmadı, randevu akışı (…NN numara, KVKK, onay) doğru, `leads.channel='whatsapp'`.
- **`scripts/eval/whatsapp.ts`** (kendi terminalinde, `read -rs` ile App Secret): `dup`, `badsig`, `burst`, `long`, `confirm-race` (+ `error`, geçersiz model adıyla deploy edilmiş `whatsapp-webhook-test`'e karşı). Test botları için sahte `phone_number_id`'li (`eval-…`) geçici kanal satırları (`wa.ts`), sahte gönderen numarası: cevap gönderimden ÖNCE DB'ye yazıldığı için oradan okunur, Graph sahte göndereni reddeder, hiçbir telefona mesaj gitmez (inbound `failed` biter; bu yüzden ölçüt `messages`'tır). Demo botunun kanal satırına dokunulmaz. `*-test` kopyası JWT doğrulamalı deploy edilir (deploy-guard değişmez); betik anon anahtarı gönderir, imza kontrolü handler'da kalır. Sonuç (2 Kasım 2026, canlı `whatsapp-webhook` v3): `dup` 4 POST → 1 satır, 1 cevap ✓; `badsig` yanlış/eksik imza 401, satır yok ✓; `burst` 3 mesaj → sıra korundu, 2 cevap, pending 0 ✓; `long` webhook 200 821 ms, cevap ~5 sn, kaynaklı ✓ — tamponlu "Beni arayın lütfen." cevap ~10 sn ama webhook 200'ü 1.057 ms (<1 sn eşiğini 57 ms aştı; 200 öncesi imza + tekrar kaydı DB yazısı, Meta'nın beklemesinin çok altında — gerçek hata sayılmadı); `confirm-race` özetten 1 sn sonra gelen "evet" sonraki turda cevaplandı, tek randevu kaydı `channel=whatsapp`, cevap "iletildi, henüz kesinleşmedi" ✓.
- **Hata yolu kanıtı (ayrı test deploy'u yapılmadı, kullanıcı kararı):** 1 Kasım 2026 14:20'de Anthropic bakiyesi bitince canlı `whatsapp-webhook` telefona `CUSTOMER_ERROR_MESSAGE`'ı gönderdi, satır `failed`, log'da yalnızca `whatsapp-webhook unexpected: Error: 400 … credit balance` (numara/metin yok). Planlanan "geçersiz model adıyla `whatsapp-webhook-test`" denemesiyle aynı yolu gösterir; `whatsapp.ts error` senaryosu gerekirse duruyor.
- **Maliyet sınırı:** ölçümden önce tahmini yaz; kullanıcı bir bakiye eşiği verdiyse her adımdan sonra harcamayı token'lardan topla (`messages.input_tokens/output_tokens` + denetim çağrıları; Sonnet 5.5 $2/M giriş, $10/M çıkış — proje ölçümlerindeki oran). Tam ölçüm yalnızca widget yolunda, owner ve WhatsApp yolunda multiturn + duman seti yeterli oldu (Kasım 2026 kullanıcı kararı).

## Test ve Geri Dönüş

- **Test kullanıcıları:** `scripts/test-users.sh create` → iki kullanıcı (`test-rag-a/b@chatbotkur.test`) + birer bot; bilgiler `scripts/.test-users.env`'de (gitignored). İş bitince `scripts/test-users.sh cleanup` (cascade ile bot/belge/sohbet de silinir, sorguyla doğrular). Gerçek kullanıcı hesabı ASLA kullanma.
- **Edge Function geri dönüşü:** önceki commit'i ayrı klasöre çıkar ve oradan deploy et:
  ```bash
  mkdir -p /tmp/rb && git archive <commit> supabase | tar -x -C /tmp/rb
  cd /tmp/rb && supabase functions deploy <fn> --project-ref ddsaqzfjcisakwfambmv   # public-*: --no-verify-jwt
  ```
- **Frontend geri dönüşü:** Vercel dashboard'da önceki deployment'ı "Promote to Production" (instant rollback).
- **Migration geri dönüşü:** yeni bir düzeltme migration'ı yaz; uygulanmış migration dosyasını değiştirme.

## Anthropic API

- **API key:** `ANTHROPIC_API_KEY` Supabase secrets'ta. Frontend'de YOK.
- **Model:** `claude-sonnet-5-5` — TEK yer: `_shared/claude.ts` `CLAUDE_MODEL` (chat + public-chat `streamReply` üzerinden kullanır). Ölçüm yapmadan değiştirme. Aynı dosyada: `effort: 'low'` (5.5 `medium`'dan itibaren neredeyse her cevaptan önce düşünür → ilk token gecikir), `max_tokens` 4096 (düşünme de sayılır), yedek model YOK (test edilmemiş model müşteriyle konuşmasın): `stop_reason: refusal` → `finishReply` yalnızca sabit yönlendirme cümlesini gönderir ve kaydeder. Düşünme token'ı `usage.output_tokens_details.thinking_tokens` → `ReplyResult.thinkingTokens` (`messages.output_tokens` düşünmeyi de içerir; `chat` `done` olayında ayrıca `thinking_tokens`). Cevap denetimi modeli ayrı: `GUARD_MODEL` (`_shared/leads.ts`, `claude-sonnet-5-5`; neden Haiku değil: Tool Use → Cevap denetimi).
- **Model değişirse (sohbet modeli):** eskisi canlıdayken "önce", sonra "sonra" ölçümü al ve yan yana karşılaştır — betikler ve sıra: `scripts/eval/README.md`. Ölçülenler: (1) uçtan uca RAG, rag-eval veri setinin 36 sorusu + 106 olumsuz örnek gerçek `chat` üzerinden (`e2e.ts` + `analyze.ts`: isabet, yanlış eşleşme, kaynak, token); `scripts/rag-eval` YALNIZCA Voyage aramasını ölçer; (2) kapalı mod 12 iletişim ifadesi × 3 (`closed.ts`); (3) açık mod 3 tur × 4 talep + her talep sonrası 3 ek mesaj (`open.ts`; KVKK, onay, 4. talep reddi, sonradan müşteriye söylenenler); (4) gecikme, tek tek (`latency.ts`). Müşteriye açmadan ölçmek için kodu `chat-test`/`public-chat-test` adıyla deploy et, sonra sil ve 404'ü doğrula. Ölçümden önce tek çağrıyla Anthropic bakiyesini kontrol et. RAG eşiği (0,40) Voyage puanıdır, sohbet modeline bağlı değildir.
- **Ölçüm kuralı (maliyet, Ekim 2026):** tam ölçüm (yukarıdaki 4 betik, iki yol) YALNIZCA prompt, model veya araç davranışı değişince. Davranışı değiştirmeyen refactor'larda: (1) prompt eşitlik testi (`_shared/prompt_golden_test.ts`, web prompt'u birebir), (2) `scripts/eval/contract.ts` (önce: canlı ↔ canlı, sonra: canlı ↔ `*-test`), (3) duman seti `scripts/eval/smoke.ts` (RAG 10, kapalı mod 4, gecikme 5) + `open.ts <etiket> 1`, yalnızca `*-test` fonksiyonunda. Başlamadan tahmini maliyeti yaz. Her tur kendi klasörüne yazar (`EVAL_RUN`, `results/runs/<tarih>-<etiket>/`). Tarihe bağlı senaryolar (`appointments.ts`: "yarın", kapalı gün) önce/sonra AYNI GÜN koşulur.
- **Sonnet 4.5 → 5.5 sonuçları (Ekim 2026):** RAG isabet 35/36 → 35/36, kaynaklı doğru cevap 26 → 35 (no-match tespiti düzeltmesiyle), yanlış eşleşme 0 → 0; kapalı mod kaçış 0/36 → 0/36; açık mod KVKK 12/12, talepler 1/1/1/0 × 3, "sizi arayacağız" sözü 24/48 → 0/48; ilk karakter medyan 1,69 → 1,26 sn (tamponlu 5,63 → 3,65 sn); 1000 mesaj ~$9,09 → ~$6,81 (giriş 2.485 → 2.788, çıkış 109 → 123, düşünme 0). İlk denemede 5.5 kaydedilen talepleri sonraki turda "ulaşmadı" diye geri aldı → geri dönüldü, talep listesi prompt'a gerçek olarak eklendi (`conversationLeads`).
- **Pattern:** Anthropic SDK ile streaming SSE. Chunk'lar Edge Function'dan frontend'e ReadableStream ile aktarılır.
- **Token log:** Her mesaj `input_tokens` ve `output_tokens` `messages` tablosuna yazılır.

## Auth

- Supabase Auth, email/şifre. Magic link opsiyonel, Faz 1'de kullanılmadı.
- `AuthContext.tsx` + `useAuth.ts` hook'u. Session yönetimi Supabase'in kendisinde.
- `ProtectedRoute.tsx` component'i ile guard.

## UI/UX Kararları (Faz 1)

- **Tema:** Koyu tema varsayılan, açık tema yok
- **Layout:** Sidebar YOK, top nav pattern (Header.tsx)
- **Loading:** Skeleton loader (Skeleton.tsx)
- **Dil:** UI Türkçe, kod İngilizce, commit mesajları İngilizce
- **Renk:** Tailwind utility class'ları, sıfır custom CSS

## Env Variables (dikkat!)

- `VITE_SUPABASE_URL=https://ddsaqzfjcisakwfambmv.supabase.co` (**sonda nokta YOK**, Faz 1'de bu yüzden bug yaşandı)
- `VITE_SUPABASE_ANON_KEY=eyJ...` (**JWT format**, `sb_publishable_` DEĞİL — Faz 1'de bu yüzden bug yaşandı)
- `ANTHROPIC_API_KEY=sk-ant-...` (**Sadece Supabase secrets'ta**, Vercel'de YOK)
- `VOYAGE_API_KEY` (**Sadece Supabase secrets'ta**, Vercel'de YOK)

## Vercel

`vercel.json` SPA fallback için zorunlu:
```json
{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }
```
Yoksa hard refresh 404 verir.

## Faz 1'de Yakalanan 7 Kritik Bug (tekrar yaşanmasın)

1. Service_role GRANT eksiği → Migration 010
2. CORS preflight'ta `apikey` header eksiği → public Edge Function'larda hatırla
3. Vercel env'de `VITE_SUPABASE_URL` sonunda fazla nokta → format kontrolü
4. Vercel ANON_KEY yanlış format → JWT format kontrol
5. Vercel SPA fallback eksik → `vercel.json` rewrites
6. RLS UPDATE `WITH CHECK` eksiği → policy yazarken WITH CHECK zorunlu
7. BotDetail unmount'ta isLoading branch bug'ı → loading kontrolü dikkatli

## Faz 2'de Yakalananlar (RAG)

1. `documents`'ta `updated_at` yokken trigger vardı → her UPDATE (soft delete) patlıyordu → Migration 014
2. ivfflat boş tabloda kurulmuştu → hnsw'ye geçildi (014)
3. `db push` boş search_path → `vector_cosine_ops` bulunamadı → operator class'ı `extensions.` ile yaz
4. `hnsw.iterative_scan` fonksiyon seviyesinde `SET` ile ayarlanamıyor → fonksiyon gövdesinde `set_config(..., true)` (015)
5. Edge Function hata yanıtlarında CORS header yoktu → tarayıcı gerçek hatayı göremez; TÜM yanıtlara corsHeaders ekle, `x-client-info`'yu Allow-Headers'a koy
6. Voyage 429 (ödeme yöntemi yok) → arama sessizce düşüyordu; `Server-Timing` desc'inde hata görünür
7. v0.1 orijinal metni saklamıyordu (parçalarda satır sonları kayıp) → yeniden parçalama imkânsızdı → `document_sources` (018)
8. Edge Function'da `SUPABASE_SERVICE_ROLE_KEY` env'i, CLI'nın verdiği legacy service_role JWT'siyle aynı string DEĞİL → admin kontrolünü string karşılaştırmasıyla yapma
9. Küçük parçalarla belge başına ~1000 parça → Voyage (128), insert (200) ve `.in("id", ...)` delete (100) batch'lenmeli; uzun `in` listesi URL sınırını aşar
10. PDF satır kaydırması: rakam içeren kısa satır fiyat satırı sanılıyordu ("7 iş / günü") → küçük harfle devam eden satır paragrafın devamı sayılır
11. (v0.3) Art arda iki başlıkta ilk başlık kayboluyordu → şube adı düşüyordu ("Akbank Kampüs" + "Çalışma Saatleri:") → başlıklar iç içe birleşir (section-30b)
12. (v0.3) robots.txt Crawl-delay'e yalnızca tarayıcı uyuyordu → sunucu da `updated_at`'e bakıp zorlar
13. (v0.3) Model no-match mesajını kendi cümleleriyle yazınca soru kaydedilmiyordu → toleranslı tespit + prompt "kelimesi kelimesine" (toleranslı tespit Ekim 2026'da kaldırıldı, ders 19)
14. (v0.3) Prompt'ta telefondan bahsetmek modele müşterinin numarasını işletmenin numarası gibi söyletti → kural: müşterinin verdiği bilgiyi tekrar etme, kaydettiğini söyleme
15. (v0.3) Kelime örtüşmesiyle soru gruplama Türkçede tutmadı (köpek/köpeğim, farklı fiiller) → embedding + `group_id` (021)
16. `npm:` ve `jsr:` supabase-js tipleri birbirine atanamaz → `_shared` modülü onu çağıran fonksiyonun client'ıyla aynı kaynaktan tip almalı (chat/public-chat: npm, embed-document/import-site: jsr)
17. (Tool Use) Talep alma kapalıyken model "bilgilerinizi not aldım" diyordu → kapalı mod için ayrı kural 6 (söz verme, doğrudan iletişime yönlendir)
18. (Tool Use) **Yasaklanan cümleleri prompt'a tırnakla yazma; model onları öğrenir. Ne yapacağını ve gerçeği yaz.** Kural 6 '"not aldım", "kaydettim" … deme' diyordu; model kaçtığında tam bu kalıbı kullandı ("Bilgilerinizi not ettim ancak…", 4'te 2). Kural ayrıca "randevu"yu kapsamıyordu → model "randevu + numara"yı kural dışı sandı. Yeniden yazılınca 10/10 temiz; kalan seyrek kaçışlar (1/36, "Sizi aramaktan mutluluk duyarız") kelime listesine sığmadığı için Haiku denetimi eklendi → 0/36
    - **Sınıflandırıcıda ayrım:** ders 18 sohbet modelinin prompt'u içindir. Haiku cevap denetimi bir sınıflandırıcıdır; ona etiketli EVET/HAYIR örnekleri vermek bu kurala aykırı değildir (cevap yazmaz, karar verir). Ama örnekler başka bir işletmeden olmalı ve `scripts/guard-check.ts`'teki cümlelerle aynı ya da çok benzer olmamalı, yoksa guard-check ezberi ölçer.
    - **Denetim talimatını yeniden yazma, ekle:** Ekim 2026'da yön kurallarını baştan yazmak (özne/nesne, üç yön) Haiku'yu temiz yönlendirmelerde de EVET'e çekti (25'te 21; "salonumuzu arayabilirsiniz", "WhatsApp'tan yazarsanız…"). 13/13 olan metin (98662e1) korunup üstüne tek cümle + örnek eklendi. Haiku 5.5 `temperature` kabul etmez (varsayılan dışı değer 400 → fail closed, her cevap sabit cümleye düşer); tutarlılık guard-check'te her örneğin 3 kez çalıştırılmasıyla ölçülür (`x/3`).
19. (Model geçişi) %60 kelime örtüşmeli no-match tespiti, kapanışı mesaja benzeyen GERÇEK cevapları da yakaladı ("Başka bir sorunuz varsa yardımcı olmaktan…"): kaynak gizlendi, soru cevaplanamayan diye kaydedildi (eski modelde 36 cevaptan 9'u). Ölçümde iki modelin 213 no-match cevabının hepsi mesajı birebir içeriyordu → yalnızca birebir + başta eşleşme.
20. (Tool Use v0.2) Haiku denetim talimatı "köstebek oyunu"na döndü: bir örneği düzelten her yeniden yazım başka bir temiz cümleyi bozdu (23/25 → 21/25). Talimatı değiştirmek yerine modeli değiştir/ölç (`guard-check --model=`), örnek başına 3 tekrar (5.5 modellerinde `temperature` yok).
21. Sonnet 5.5'te `thinking: {type: 'disabled'}` 400 döner → düşünmeyi kapatmak için `between_tools`; `temperature` varsayılan dışı değer 400 (denetim fail closed olduğu için sessizce her cevabı sabit cümleye düşürürdü).
22. PostgREST timestamptz'yi `+00:00` ile döndürür, `toISOString()` `.000Z` üretir → tarihleri metin olarak değil an olarak karşılaştır (ölçüm betiğinde yanlış "gerçek aralık yok" sonucu).
23. (Kasım 2026) **Geçmişte yalnızca metin varsa model kendi doğru cevabını geri alır.** Arama yalnızca o anki mesajla yapılıyordu; prompt'ta önceki cevaplar vardı ama dayandıkları parçalar yoktu. Kural 5 ("Sadece bilgi tabanından cevap ver") ile model eski cevabını uydurma sayıp "verdiğim fiyat kayıtlı değil, yanlıştı" diyordu (takip cevaplarının ~%78'i), parça geri gelince "aslında doğruydu". "Talepler ulaşmadı" (ders 18 notu, `conversationLeads`) ile AYNI desen: modele geçmiş cevabının neye dayandığını gerçek olarak ver (027 + `carryover.ts`) ve prompt'ta gerçeği söyle (kural 5), yasaklı cümle yazma. Kaynak "bilmiyorum" cevabında da saklanmalı: bu cevaplar no-match cümlesinden sonra belgeden bilgi ekleyebiliyor, kaynağı düşünce bir sonraki tur onu geri alıyordu (ilk ölçümde kalan 3 vakanın 3'ü).
24. (WhatsApp) Panel rozeti `leads.channel`'dan okunur, `conversations` join'inden değil: sahibin `conversations` SELECT policy'si `user_id = auth.uid()`, widget/WhatsApp sohbetlerinde `user_id` NULL → join her zaman boş döner.
25. (Ölçüm betikleri) **`supabase db query` çıktısı ajan ortamında ve normal terminalde farklı:** ajan altında (`AI_AGENT`/`CLAUDECODE` tanımlı) satırlar `{boundary, rows, warning}` ile sarılır, normal terminalde düz JSON dizi (`[…]`, `[]`) basılır. Yalnızca sarmalayıcıyı tanıyan betik kullanıcının terminalinde başarılı INSERT'i "JSON değil" sayıp tekrar gönderdi → unique indeks hatası (Task 12). Kural: CLI çıktısını okuyan betikleri İKİ ortamda da dene (ajan değişkenleri olmadan: `env -u AI_AGENT -u CLAUDECODE … deno run …`); her iki biçimi oku (`scripts/eval/wa.ts` `parseRows`); yazmaları idempotent yap (`ON CONFLICT DO NOTHING`, DELETE) ve exit 0 sonrası tekrar gönderme; SQL hatasını (4xx) tekrar deneme.

## TypeScript Kuralları

- Strict mode, `any` yasak
- Type-only import: `import type { Foo } from '...'`
- Form events: `React.FormEvent<HTMLFormElement>` (SubmitEvent değil)

## Faz 3'e Ertelenenler (YAPMA)

- Stripe / ödeme entegrasyonu
- Multi-tenancy / workspace desteği
- Email bildirimleri
- Bunlar Faz 2'nin scope'unda değil, kod ekleme.

## Genel Kurallar

- **API anahtarı gereken adımlar** (ör. `scripts/guard-check.ts`): kullanıcıdan anahtarı `!` ile oturuma yazmasını ASLA isteme (sohbet geçmişine/loglara düşer). Komutu ver ve "kendi terminalinde `read -s` ile çalıştır" de: `read -rs K && ANTHROPIC_API_KEY="$K" <komut>; unset K`. Sonucu kullanıcı yapıştırır.
- Her yeni özellik için önce mevcut kodu kontrol et, tekrar yazma
- DB değişiklikleri migration dosyası olarak
- Console.log production'da bırakma
- Hata mesajları kullanıcıya Türkçe ve anlaşılır
- Commit mesajlarına ve PR açıklamalarına AI imzası/co-author satırı ekleme (`Co-Authored-By: Claude`, `Claude-Session`, `Generated with Claude Code` vb. YOK)
