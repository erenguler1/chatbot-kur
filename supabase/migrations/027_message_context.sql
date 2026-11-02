-- =============================================================================
-- 027_message_context.sql
-- =============================================================================
-- Amac: Asistan cevabi yazilirken modele gosterilen belge parcalarinin id'leri
-- ve okuma amacli arac sonuclari (randevu_zamani_kontrol_et) mesajla birlikte
-- saklanir. Sonraki turda son 3 asistan cevabinin kaynaklari yeni aramanin
-- sonuclariyla birlikte prompt'a girer (_shared/carryover.ts).
--
-- Neden: arama yalnizca o anki mesajla yapiliyordu; gecmisteki cevaplarin
-- dayandigi parcalar prompt'ta olmayinca model kendi dogru cevabini uydurma
-- sayip geri aliyordu ("verdigim fiyat kayitli degil").
--
-- source_chunk_ids: documents.id listesi (FK yok; parca silinirse/soft delete
--   olursa okuyan sorgu bot_id + deleted_at IS NULL ile filtreler, eski id
--   sessizce duser). NULL = belge kullanilmadi ("bilmiyorum", belgesiz bot).
-- tool_results: [{name, ok, message}] — sunucunun urettigi metin; musteri
--   adi/telefonu icermez (talep araclari saklanmaz, onlarin gercegi leads
--   tablosundadir).
--
-- public-get-messages kolonlari acikca sectigi icin bu alanlar musteriye
-- gitmez. Mevcut tablo seviyesi GRANT'ler (008, 010) yeni kolonlari kapsar;
-- authenticated yalnizca kendi sohbetine (messages_insert_own) yazabilir.
-- =============================================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS source_chunk_ids UUID[],
  ADD COLUMN IF NOT EXISTS tool_results JSONB;

ALTER TABLE public.messages
  ADD CONSTRAINT messages_tool_results_array
  CHECK (tool_results IS NULL OR jsonb_typeof(tool_results) = 'array');
