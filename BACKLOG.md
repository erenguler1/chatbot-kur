# ChatBotKur — Backlog

## Faz 1 (3-4 hafta) — Demo Edilebilir SaaS

Şu an çalışılan plan. Bittiğinde paylaşılabilir, çalışan SaaS.

### Hafta 1 — Foundation + Bot CRUD
- [x] DB tasarımı (bots, qa_pairs tabloları, RLS policies, GRANT) — Gün 1, tag: scaffold-v0.1
- [x] Auth (Login/Signup/ForgotPassword/Dashboard placeholder) — Gün 2, tag: auth-v0.1
- [x] Bot listesi sayfası (responsive, filter, sort, Supabase, RLS verified) — Gün 3, tag: bots-v0.1
- [ ] Yeni Bot Oluştur sayfası (/bots/new) — Gün 4
- [ ] Bot Detay sayfası (/bots/:id - görüntüle/düzenle) — Gün 5
- [ ] Bot silme (Radix Dialog ile onay) — Gün 5

### Hafta 2 — QA Pairs + Prompt Engineering
- [ ] QA pairs CRUD (bot detayında soru-cevap ekle/sil/güncelle)
- [ ] Bulk import (Excel veya CSV'den toplu QA yükleme) — opsiyonel
- [ ] System prompt builder (bot tonu + business_type + qa_pairs → final prompt)
- [ ] Prompt önizleme paneli (oluşan prompt'u görmek için)

### Hafta 3 — Claude API + Test Sohbeti
- [x] Claude API entegrasyonu (anthropic SDK, env'de API key) — Edge Function (chat) + streaming SSE
- [x] Bot Detay sayfasına "Test Sohbeti" sekmesi — BotTest sayfası
- [x] Mesajlaşma UI (kullanıcı → bot, bot → kullanıcı, history) — optimistic update + streaming bubble + Sıfırla
- [x] Token/cost takibi (mesaj başına basit log) — messages tablosunda input_tokens/output_tokens

### Hafta 4 — Public Widget + Deploy
- [x] Embed script veya web component (public/embed.js — vanilla JS IIFE, floating button + iframe toggle)
- [x] Public widget sayfası /widget/:botId (Widget.tsx — anonim chat + history)
- [x] Public chat endpoint (public-chat + public-get-messages Edge Functions, no JWT, service_role)
- [x] Bot Detay'da "Web Sitene Ekle" sekmesi (embed kodu kopyala)
- [x] Vercel deploy + env config (chatbot-kur.vercel.app live, SPA fallback vercel.json eklendi)
- [ ] Custom domain (opsiyonel)
- [x] Faz 1 polish günü (BACKLOG güncelleme, polish notları Faz 2'ye taşındı)

---

## Faz 2 (sonra eklenir, Faz 1 bittiğinde başlar)

Faz 1 çalışıyor; Faz 2 üstüne kalite katar. Sırası kullanıcı geri bildirimine göre değişebilir.

### RAG / Belgeler
- [x] PDF yükleme — metin tabanlı (v0.2)
- [x] Kısa/çok konulu metinlerde parçalama — section-30, eşik 0,40 (v0.2; "glutensiz" 0,26 → 0,45)
- [ ] Taranmış PDF için OCR
- [x] Web sitesinden içe aktarma — sitemap/bağlantılar, 30 sayfa, SSRF koruması, robots.txt + Crawl-delay, Yeniden tara (v0.3)
- [x] Cevaplanamayan sorular paneli — maskeleme, anlam bazlı gruplama, Q&A'ya çevir / yoksay, 90 gün (v0.3)
- [ ] JavaScript ile yüklenen siteler (SPA): içerik boş geliyor, şimdilik Türkçe uyarı veriliyor. Headless tarayıcı (ör. harici render servisi) gerekir; Edge Function'da çalışmaz
- [ ] Site içe aktarmada ürün/kategori sayfaları ve yasal metinler (KVKK, çerez) 30 sayfalık kotayı dolduruyor; sayfa seçimi (kullanıcı listeden işaretlesin) veya yasal sayfaları sona atma
- [ ] Zamanlanmış otomatik "Yeniden tara" (haftalık; pg_cron + import-site)
- [ ] DNS rebinding'e karşı tam koruma: çözülen IP'ye bağlanıp Host/SNI ile istek (şu an kontrol ile fetch arasında küçük pencere var)
- [ ] Belge düzenleme (şimdilik sil + yeniden ekle; orijinal metin artık saklandığı için kolaylaştı)
- [ ] Eş anlamlı ifade eşleşmesi: "Geç kalırsam ne olur?" ↔ "gecikmelerde" (0,379, eşik altı); v0.3 canlı örnek: "Kronotrop ne zaman kuruldu?" ↔ "2012'de yola çıktık" (0,335). Olası çözüm: **hibrit arama** — anlam araması (pgvector) + anahtar kelime araması (Postgres full-text, `tsvector`, Türkçe yapılandırma/unaccent) birlikte, sonuçlar RRF (reciprocal rank fusion) ile birleştirilir; alternatif/ek: sorgu genişletme/yeniden yazma. rag-eval'e bu soruları ekleyip ölç
- [ ] **Sohbete göre arama** (hibrit arama adımıyla birlikte ele alınacak): arama hâlâ yalnızca o anki mesajla yapılıyor; "peki ya erkek?", "o kaç dakika sürüyor?" gibi önceki mesaja dayanan sorularda sorgu eksik kalır. Kasım 2026 düzeltmesi (027, `_shared/carryover.ts`) yalnızca son 3 cevabın kaynaklarını yeniden gösteriyor (geri alma hatası); yeni bilgiyi bulmuyor. Seçenekler: son 1–2 müşteri mesajını sorguya eklemek, ya da kısa bir modelle sorguyu bağımsız soruya çevirmek (gecikme + maliyet). Hibrit aramayla aynı rag-eval turunda, çok mesajlı sorularla (`scripts/eval/multiturn.ts`) ölç
- [ ] Eval setini büyüt (gerçek müşteri soruları geldikçe); şu an 36 + 106 soru, eşik payı dar (en yüksek yanlış 0,39 / eşik 0,40)

### Tool Use
- [ ] KVKK sabit cümlesi botun tonuna göre iki sürüm (sen/siz): şu an tek cümle ("Bilgileriniz yalnızca … sizinle iletişim için kullanılacak.") her tonda "siz"; `casual`/`friendly` botlarda cevap "sen" derken cümle "siz" diyor. `kvkkSentence(name, tone)`; sunucu doğrulaması (`confirmedCustomer`, çekirdek "sizinle iletişim için kullanılacak") iki sürümü de kabul etmeli; prompt kural 6b/7c ve testler güncellenir; ölçüm: `open.ts` + `appointments.ts` (KVKK sayısı)
- [x] İletişim talebi (lead capture) — özet + KVKK + açık onay, sunucu doğrulaması, Talepler sekmesi, rozet, aç/kapa, 180 gün (v0.1)
- [ ] E-posta bildirimi (yeni talep): alan adı alınınca Resend (ücretsiz: ayda 3.000 / günde 100 e-posta, 1 alan adı; DNS doğrulaması gerekir). Şimdilik yalnızca panel rozeti
- [x] Saat bilgisi + çalışma saatleri — sunucudan İstanbul saati ve 7 gün, gün gün saat + tatil notu, "şu an açık/kapalı" sunucuda (v0.2)
- [x] Randevu talebi aracı — hizmet + gün/saat ("yarın öğleden sonra" → gerçek aralık, sunucuda), çalışma saati kontrolü, aynı onay/KVKK/sınır, Talepler'de "Randevu", varsayılan kapalı (v0.2)
- [x] KVKK: işletmenin sildiği talepler ve cevaplanamayan sorular aynı gece fiziksel silinir (024)
- [ ] Google Takvim entegrasyonu: randevu talebini işletmenin takvimine "onay bekliyor" etkinliği olarak ekle, dolu saatleri müsaitlik kontrolüne kat (OAuth, işletme başına takvim; bot yine kesinleştirmez)
- [ ] Randevu: hizmet süresi + aynı saate çakışan talepleri işaretleme (şimdilik yalnızca çalışma saati kontrolü)
- [ ] Randevu: hizmetin bilgi tabanında olup olmadığını sunucuda doğrula (şimdilik prompt kuralı)
- [ ] Tatil notunu yapılandırılmış alan yap (tarih aralığı + kapalı/özel saat) → "şu an açık" ve randevu kontrolü sunucuda notu da dikkate alsın
- [ ] Saat bilgisi maliyeti (~488 giriş token'ı/mesaj, 1000 mesajda ~+$0,98, ~%14): çalışma saati boşsa 7 günlük tabloyu ekleme (yalnızca şu anki tarih/saat), doluysa kısa yaz (ör. "bugün/yarın" + haftalık program tek satır); sonra rag-eval kısa tur + appointments.ts ile tekrar ölç
- [ ] Randevu botunda randevu konuşmasındaki her mesaj tamponlanıp denetleniyor (ilk karakter ~5,3 sn): yalnızca talep oluşturan (araç çağrısı olan) veya tarih/saat geçen cevaplar denetlensin; diğerleri akarak gitsin
- [ ] Cevap denetimi Sonnet 5.5 (Haiku'nun ~20 katı maliyet): daha ucuz bir model iki zıt örneği ayırabildiğinde guard-check ile tekrar ölç
- [ ] Panel "Prompt" önizlemesi (`src/lib/promptBuilder.ts`) sunucudaki prompt'un eski hâli: saat, talep kuralları yok; sunucudan üretilmiş prompt'u göster
- [ ] Sipariş durumu sorgulama (e-ticaret; sipariş no + doğrulama, harici API/entegrasyon gerekir)
- [ ] Talepler: Test Sohbeti'nden gelenleri ayır (kaynak alanı) ve dışa aktar (CSV)
- [ ] Cevaplanamayan sorular için no-match'i metin yerine araçla işaretleme (yapılandırılmış sinyal)
- [ ] Talep alma kapalıyken cevap denetimi sabit cümleye düşerse müşterinin asıl sorusu (ör. fiyat listesi) cevapsız kalıyor → kısa cevap + sabit cümle (cevabın sözsüz kısmını koruyacak bir yol)

### WhatsApp
- [x] v0.1 — Meta test numarası, demo kuaför botu; imzalı webhook, `wamid` tekrar eleme, sohbet kilidi, widget'la aynı tur (`turn.ts`), numara son 2 hane + `WHATSAPP` işareti, yazı dışı mesaja sabit cümle, panelde WhatsApp rozeti (Kasım 2026)
- [ ] İşletmelerin kendi numarasını bağlaması: Embedded Signup + Meta Tech Provider başvurusu (şu an tek test numarası, kanal satırı elle)
- [ ] İşletme başına erişim token'ı (Supabase Vault), şu an tek kalıcı sistem kullanıcısı token'ı secret'ta
- [ ] Meta Business Tools / MCP notu: Faz 2 MCP adımında WhatsApp araçlarının MCP'den mi doğrudan Graph'tan mı çağrılacağı kararı
- [ ] Ses ve görsel mesajlar (`whatsapp_message_type_stats` sayaçlarına bakarak öncelik ver): ses → metne çevirme, görsel → Image adımı
- [ ] Şablon mesajlar (24 saat penceresi dışında işletmenin başlattığı mesaj; ör. randevu onayı) — Meta onaylı şablon gerekir
- [ ] `chat` (Test Sohbeti) de `_shared/turn.ts`'e alınsın; şu an `carryover.ts` iki yerde çağrılıyor (chat + turn.ts), mantık tekrarı küçük ama aynı değişiklik iki kez yazılıyor
- [ ] Çökmüş kilitte sahipsiz mesaj: tur sahibi kira süresi (120 sn) içinde çökerse bekleyen mesajlar bir sonraki müşteri mesajına kadar cevapsız kalır → pg_cron ile eski `pending` satırları için turu yeniden tetikleme (ledger Task 8 minor'ları: `pending()` hatası, aynı saniyede gelen mesajların sırası)
- [ ] Webhook 200 süresi: Task 12'de bir vakada 1.057 ms (diğeri 821 ms; muhtemelen soğuk başlangıç; 200'den önce imza + `whatsapp_record_inbound` DB yazısı var). Canlıda p95'i izle (Supabase function logs / `execution_time_ms`); Meta'nın zaman aşımının çok altında ama yükselirse 200'ü tekrar kaydından önce dönmeyi değerlendir (tekrar eleme o zaman arka plana geçer)
- [ ] `publicSend` ölçüm istemcisi gövdeyi tek seferde okuyor → public yolunda "ilk karakter" = toplam süre; akışı okuyacak şekilde düzelt

### Kalite ve Eval
- [ ] Eval set'leri (bot başına test soruları, otomatik scoring)
- [ ] Bot kalite skoru dashboard'u
- [ ] Conversation analytics (en sık sorulan sorular; "anlaşılamayan" kısmı v0.3 cevaplanamayan sorular paneliyle kısmen geldi)
- [ ] Cevaplanamayan sorular: no-match tespiti metin eşleşmesine dayanıyor (model cümleyi değiştirebilir); yapılandırılmış sinyal (tool use / ayrı alan) Faz 2 Tool Use ile düşünülebilir
- [ ] Test Sohbeti soruları da panele düşüyor (bot sahibinin denemeleri); kaynağa göre filtre (widget / test) eklenebilir

### Maliyet ve Kullanım
- [ ] Detaylı Claude API logging (her conversation kaç token, kaç $)
- [ ] Bot başına maliyet dashboard'u
- [ ] Kullanım limiti / quota yönetimi
- [ ] Kullanıcı bazında plan/billing (free/pro tier)

### Güvenlik (Production katmanları)
- [ ] Rate limiting (saatte/günde max conversation)
- [ ] Prompt injection koruması
- [ ] Inappropriate content filter
- [ ] CAPTCHA public widget'ta

### Conversation Tracking
- [ ] Gerçek conversation_count tracking (bots tablosuna kolon veya aggregate view)
- [ ] qa_count tracking (qa_pairs sayımı)
- [ ] Conversation history kalıcı saklama
- [ ] Bot performansı metrikleri

### Analytics ve Monitoring
- [ ] Sentry error tracking
- [ ] Plausible veya Umami web analytics
- [ ] User behavior tracking (hangi sayfada ne kadar kalıyor)
- [ ] Database query performance monitoring
- [ ] **(ÖNCELİK YÜKSELDİ, 1 Kasım 2026: 3. kesinti)** Anthropic bakiyesi düşükken uyarı. Bakiye üç kez bitti, her seferinde canlı sohbet tamamen durdu ve fark eden biz olduk: (1) 28 Ekim, ölçüm sırasında; (2) 31 Ekim 23:2x, "önce" ölçümü yarıda kaldı, widget ve Test Sohbeti sabit hata cümlesi verdi; (3) 1 Kasım 14:20, WhatsApp'ın ilk duman testi (`whatsapp-webhook` log'unda 400 "credit balance is too low", müşteriye `CUSTOMER_ERROR_MESSAGE`, `whatsapp_inbound` `failed`). Seçenekler: Console'daki bakiye/limit e-postası ve otomatik yükleme (kod gerektirmez, önce bunu aç); Edge Function'da `credit balance` hatası alınınca tek seferlik bildirim (aynı hata için dakikada bir kez; e-posta bildirimi Faz 3'e ertelendiği için önce log + panelde uyarı); Usage/Cost Admin API ile günlük kontrol. Ölçüm öncesi tek çağrılık bakiye kontrolü (README) kesintiyi önlemiyor, yalnızca ölçümü koruyor.

### Admin
- [ ] Admin paneli (tüm kullanıcılar, tüm botlar)
- [ ] Manuel bot askıya alma
- [ ] Kullanıcı destek paneli
- [ ] Audit log

### Deployment ve DevOps
- [ ] Staging environment (preview deployments)
- [ ] CI/CD pipeline (otomatik test + deploy)
- [ ] Database backup strategy
- [ ] Migration codification (Migration 004 GRANT — manuel uygulandı, dosyaya eklenecek)
- [ ] Custom domain SSL
- [ ] CDN config
- [ ] Health check endpoints

### Kullanıcı Deneyimi
- [ ] Email notifications (yeni soru geldi, haftalık özet)
- [ ] Dark / light mode toggle (şu an sadece dark)
- [ ] Bot template'leri (iş kollarına hazır şablonlar)
- [ ] Multi-language UI (en, tr beraber)
- [ ] Bulk operations (botları toplu sil/aktive et)
- [ ] Bot kopyalama gerçek işlev
- [ ] Bot dışa aktar (JSON/CSV)
- [ ] Onboarding tour (ilk kullanıcı için)

### Chat & Streaming (Hafta 3'ten gelen polish noktaları)
- [ ] AbortController: useStreamingChat hook unmount olduğunda aktif fetch'i durdurmak. Şu an unmount sırasında fetch arka planda devam ediyor.
- [ ] Network hata mesajlarının Türkçe çevirisi: "Failed to fetch", "NetworkError" gibi browser/SDK mesajları kullanıcıya İngilizce görünüyor. Bir mapping katmanı eklenmeli.
- [ ] Orphan user message cleanup: Streaming sırasında Claude fail olursa user mesajı DB'de kalıyor, assistant cevabı yok. UI'da "Tekrar Dene" veya soft-delete cleanup gerekli.
- [ ] Auto-scroll sticky bottom: streamingText değişince sürekli alta gider. Kullanıcı yukarı scroll yapınca auto-scroll devre dışı kalmalı, en alta inince geri açılmalı (ChatGPT/Slack pattern).
- [ ] Streaming chunk parçalama iyileştirmesi: Edge Function şu an Anthropic'in default chunk boyutunu kullanıyor (genelde 1-3 kelime). Kelime sınırından parçalamak daha akıcı hissettirebilir. Performans değil UX kararı.
- [ ] Token sayacı UI: Conversation'da toplam input/output token + yaklaşık dolar maliyeti göster ("Bu sohbet $0.003"). Verisi messages tablosunda zaten var.
- [ ] "Geçmiş sohbetlerim" listesi: BotTest sekmesinde dropdown veya sidebar — kullanıcı eski conversation'lara dönebilsin. Şu an Sıfırla yeni oluşturuyor ama eskiyi göremezsin.
- [ ] Bot mesajına "yanlış cevap" feedback butonu (thumbs down): Veri toplama + prompt iyileştirme için.

### Type & Code Quality (Hafta 1-3'te biriken)
- [ ] SubmitEvent<HTMLFormElement> vs React.FormEvent<HTMLFormElement> tutarsızlığı: BotSettings/NewBot/Login/Signup/ForgotPassword SubmitEvent kullanıyor (yanlış tip), QAFormDialog ve BotTest FormEvent kullanıyor (doğru tip). Tüm dosyaları FormEvent'e çevir.
- [ ] supabase.ts'te SUPABASE_URL export edilmemiş, useStreamingChat env'i tekrar okuyor. Tek yerden export pattern'i.
- [ ] Anthropic SDK npm:@anthropic-ai/sdk yerine Deno-native veya pinned version. Şu an "npm:@anthropic-ai/sdk" latest çekiyor, breaking change ihtimali.

### Hafta 4'ten Gelen Polish Noktaları
- [ ] iframe state senkronizasyonu (postMessage): Widget iframe içinde refresh olduğunda embed.js'in isOpen state'i sıfırlanmıyor, ama buton hala X ikonunda kalıyor. Parent ↔ iframe postMessage ile state senkronizasyonu yapılmalı.
- [ ] Environment variable validation: VITE_SUPABASE_URL veya VITE_SUPABASE_ANON_KEY yanlış formatta olursa app startup'ta net hata vermeli (anon key JWT format kontrolü, URL trailing dot kontrolü gibi). Şu an sessizce "ağ bağlantısı kesildi" hatasıyla patlıyor.
- [ ] CORS preflight headers pattern: public-* Edge Function'larda Access-Control-Allow-Headers'da apikey eksikti, browser preflight reddediyordu. Yeni public Edge Function eklenirse şablonda apikey otomatik olsun (template veya helper).
- [ ] localStorage erişimi olmayan ortamlar (iframe sandbox, Safari private mode): usePublicBot'ta session_id her refresh'te yeniden üretiliyor → history kaybı. Cookie veya postMessage-tabanlı parent storage düşünülmeli.
- [ ] iframe içinde Widget mobile detection: window.matchMedia('(max-width: 480px)') sadece mount'ta bakılıyor, resize olunca güncellenmiyor. resize listener ile reactive yapılmalı.
- [ ] Anon select policy genişletme: Migration 011 sadece bots tablosu için. Faz 2'de qa_pairs için de anon SELECT istenebilir (Hakan amca'nın bot'unun cevap kütüphanesini "şeffaf" göstermek için landing page'de — opsiyonel).
- [ ] Vercel SPA fallback dokümante edilmeli: README'de "vercel.json gerekli" notu olmalı.

### Diğer
- [ ] PWA support (telefona "app" gibi yüklenebilsin)
- [ ] Webhook destekleri (bot'a yeni soru gelince Slack/email)
- [ ] Bot için A/B test
- [ ] Multi-user team / workspace desteği

---

## Notlar

- Bu BACKLOG yaşayan bir dosya. Yeni fikir aklına gelirse "Faz 2 / Diğer" altına ekle.
- Faz 1 boyunca buraya bakma stresi yapma; kafan rahat olsun, her şey not edildi.
- Faz 1 bitince Faz 2'nin ilk işini seçmek için gerçek kullanıcı geri bildirimi en iyi rehber.
