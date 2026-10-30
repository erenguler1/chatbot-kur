-- =============================================================================
-- 025_business_hours_appointments.sql
-- =============================================================================
-- Amac: Calisma saatleri + randevu talebi (Faz 2 Tool Use v0.2).
--
-- - bots.business_hours: panelde girilen haftalik program, NULL = tanimli
--   degil (bot belge/Q&A'ya bakar). Bicim (_shared/hours.ts parseBusinessHours):
--     {"days": [7 eleman, 0 = Pazartesi ... 6 = Pazar;
--               {"open": "09:00", "close": "20:00"} veya null = kapali],
--      "note": "isteğe bagli tatil notu" veya null}
--   close <= open ise kapanis ertesi gune sarkar (ör. 18:00-02:00).
--   Ayrintili dogrulamayi sunucu yapar; burada yalnizca kaba bicim ve boyut.
-- - bots.appointment_capture_enabled: randevu talebi araci (varsayilan KAPALI).
-- - leads.kind: 'contact' (iletisim talebi) | 'appointment' (randevu talebi).
--   Ayni tablo: ayni panel, KVKK, silme, saklama ve oturum basina ORTAK sinir
--   (_shared/leads.ts MAX_LEADS_PER_CONVERSATION, conversation_id ile sayilir).
-- - Randevu: service + preferred_start/preferred_end (sunucunun "yarin
--   ogleden sonra" gibi ifadeden cevirdigi gercek aralik, Turkiye saati) ve
--   telefon zorunlu. Tek saat istenirse start = end.
-- - authenticated yine yalnizca status / deleted_at guncelleyebilir (022).
--
-- Onkosul: 002, 022.
-- =============================================================================

ALTER TABLE public.bots
  ADD COLUMN business_hours JSONB,
  ADD COLUMN appointment_capture_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT bots_business_hours_shape CHECK (
    business_hours IS NULL OR (
      jsonb_typeof(business_hours) = 'object'
      AND jsonb_typeof(business_hours -> 'days') = 'array'
      AND jsonb_array_length(business_hours -> 'days') = 7
      AND pg_column_size(business_hours) <= 4096
    )
  );

ALTER TABLE public.leads
  ADD COLUMN kind            TEXT        NOT NULL DEFAULT 'contact',
  ADD COLUMN service         TEXT,
  ADD COLUMN preferred_start TIMESTAMPTZ,
  ADD COLUMN preferred_end   TIMESTAMPTZ,
  ADD CONSTRAINT leads_kind_check CHECK (kind IN ('contact', 'appointment')),
  ADD CONSTRAINT leads_service_length CHECK (service IS NULL OR char_length(service) BETWEEN 1 AND 100),
  ADD CONSTRAINT leads_appointment_fields CHECK (
    kind <> 'appointment' OR (
      service IS NOT NULL AND phone IS NOT NULL
      AND preferred_start IS NOT NULL AND preferred_end IS NOT NULL
      AND preferred_end >= preferred_start
    )
  );
