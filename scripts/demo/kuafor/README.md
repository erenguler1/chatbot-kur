# Demo botu: Kumru Saç Atölyesi (hayalî)

WhatsApp v0.1 demosu, demo videosu ve landing page için. **Gerçek hesapta** panelden oluşturulur (test kullanıcısında değil; `scripts/test-users.sh cleanup` silmesin). Ölçümlere (`scripts/eval`) GİRMEZ.

İşletme hayalîdir. Ad, Kasım 2026'da kısa web aramasıyla kontrol edildi ve gerçek bir kuaförle çakışma bulunmadı ("Ayna Kuaför" adayı, İstanbul'daki "Ayna Ayna" salonuna yakın olduğu için elendi). Telefon açıkça sahte (`0212 000 00 00`), e-posta `.example` alanında (RFC 2606), adres hayalî (kapı numarası yok).

Bütün değerler `settings.json`'da.

## Panelde adımlar

1. **Yeni bot**: Ad `Kumru Saç Atölyesi`, İşletme türü **Kuaför / Berber**, Ton **Samimi**, Açıklama / Karşılama mesajı / Bilgi yoksa mesajı `settings.json`'dan.
2. **Ayarlar → İletişim bilgileri**: Telefon `0212 000 00 00`, E-posta `info@kumrusac.example`, Adres `settings.json`'daki metin, WhatsApp boş.
3. **Ayarlar → Çalışma Saatleri**: Pazartesi–Perşembe 10:00–20:00, Cuma 10:00–21:00, Cumartesi 09:00–19:00, Pazar kapalı. Tatil notu `settings.json` → `business_hours.note`.
4. **Ayarlar**: "İletişim talebi al" **açık**, "Randevu talebi al" **açık** → Kaydet.
5. **Belgeler → Metin olarak ekle** (iki ayrı belge, dosyanın tamamı yapıştırılır):
   - Ad `Hizmetler ve Fiyatlar` ← `hizmetler-fiyatlar.md`
   - Ad `İptal ve Erteleme Politikası` ← `iptal-politikasi.md`
6. **Sorular & Cevaplar**: `settings.json` → `qa_pairs` (5 çift).
7. Bot id'sini (adres çubuğundaki `/bots/<id>`) Claude'a ver. Claude, belgelerin parçalandığını `document_uploads` sorgusuyla doğrular (beklenen: hizmetler ~14, iptal ~7 parça).
