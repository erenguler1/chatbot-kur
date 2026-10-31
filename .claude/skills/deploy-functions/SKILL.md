---
name: deploy-functions
description: Supabase Edge Function'larını güvenli deploy eder — canlı kaynakla birebir karşılaştırır, test eder, doğru JWT bayrağıyla tek tek deploy eder, sonra doğrular ve geri dönüş yolunu verir.
argument-hint: "[fonksiyon ...]  (boş = değişen tüm fonksiyonlar)"
disable-model-invocation: true
---

# /deploy-functions

Edge Function deploy'u. Kurallar AGENTS.md → "Edge Functions" ve "Test ve Geri Dönüş" bölümlerinden gelir. Yardımcı script'ler bu klasörde:

- `plan.sh [fn ...]`: canlı kaynağı `supabase functions download` ile indirip yereldekiyle **birebir** karşılaştırır (her fonksiyon kendi klasörü ve import ettiği `_shared` dosyalarıyla). Canlı kopyayı `supabase/.temp/deploy-backups/<fn>-v<sürüm>/` altına geri dönüş yedeği olarak koyar. Salt okur.
- `verify.sh fn[:sürüm] ...`: sürümü, `verify_jwt`'yi, CORS preflight'ı ve JWT'li fonksiyonlarda kimliksiz POST → 401'i kontrol eder. Model çağırmaz, veri yazmaz.

Script'leri proje kökünden çalıştır: `.claude/skills/deploy-functions/plan.sh`.

## Adımlar

1. **Plan.** `plan.sh $ARGUMENTS` çalıştır.
   - Hepsi `AYNI` ise dur: "Canlı zaten güncel" de, deploy etme.
   - `$ARGUMENTS` içinde `rag-eval` veya `*-test` varsa bunlar test fonksiyonudur. Kullanıcıya hatırlat: iş bitince `supabase functions delete <fn>` çalıştırılmalı, ardından `functions list` ve 404 ile silindiği doğrulanmalı. Canlıda BIRAKMA.
   - Kullanıcının istemediği bir fonksiyon `FARKLI` çıkarsa (ör. yalnızca `chat` istendi ama `public-chat` da aynı `_shared` değişikliğini taşıyor) bunu söyle. `_shared` değişikliği iki sohbet fonksiyonunu da etkiler; biri deploy edilip öbürü edilmezse widget ile Test Sohbeti farklı davranır.

2. **Commit kontrolü.** Plan `COMMIT EDİLMEMİŞ` gösteriyorsa dur ve kullanıcıya sor. Geri dönüş commit'lere dayanır; commit'siz kod canlıya çıkarsa hangi kodun canlıda olduğu bilinemez. Kullanıcı açıkça "commit'siz deploy et" demedikçe devam etme.

3. **Test.** `cd supabase/functions && deno test _shared/ && deno check <hedef>/index.ts ...` çalıştır. Hata varsa dur, çıktıyı göster.

4. **Deploy: her fonksiyon ayrı bir Bash çağrısıyla.**
   - Sıra: önce JWT'li fonksiyonlar (`chat`, `embed-document`, `import-site`), sonra `public-*`. Böylece değişiklik müşteriye açılmadan önce Test Sohbeti'nde görülür.
   - Komutu plandaki gibi kullan: `public-*` → `--no-verify-jwt`, diğerleri onsuz. `deploy-guard` hook'u yanlış bayrağı engeller; engellerse bayrağı düzelt, hook'u aşmaya çalışma.
   - Her deploy komutu `ask` izni yüzünden kullanıcıdan onay ister. Bu onay, "her deploy'dan önce sor" tercihinin karşılığıdır. Ayrıca AskUserQuestion sorma, birden fazla deploy'u tek komutta `&&` ile birleştirme.
   - Kullanıcı bir deploy'u reddederse kalanlara geçmeden sor.

5. **Doğrula.** Her deploy'dan hemen sonra `verify.sh <fn>:<eski sürüm + 1>` çalıştır.
   - `✗` çıkarsa dur. Plandaki "geri dönüş" komutunu göster ve geri dönülsün mü diye sor. Kendiliğinden geri dönme: geri dönüş de bir deploy'dur.

6. **Rapor.** Kısa bir tablo ver: fonksiyon, `vEski → vYeni`, deploy edilen commit (`git rev-parse --short HEAD`), doğrulama sonucu, geri dönüş komutu (yedek klasörü). Ardından gerekiyorsa şunları ekle:
   - `prompt.ts`, `claude.ts`, `leads.ts`, `hours.ts`, `appointments.ts` veya `tools.ts` davranışı değiştiyse AGENTS.md'ye göre ölçüm gerekebilir (`scripts/eval/README.md`).
   - `chunking.ts` (`CHUNKER_ID`) değiştiyse `scripts/reprocess-documents.ts --dry` adımı gerekir.
   - Frontend ayrıdır: Vercel `main`'e push ile deploy olur.

## Yapma

- `supabase functions deploy` komutunu isimsiz çalıştırma: `config.toml` olmadığı için hepsi `verify_jwt=true` ile gider ve widget bozulur.
- `embed-document`'i (veya başka bir JWT'li fonksiyonu) `--no-verify-jwt` ile deploy etme: admin kontrolü JWT'ye dayanır.
- Plan, test veya doğrulama adımını "küçük değişiklik" diye atlama.
