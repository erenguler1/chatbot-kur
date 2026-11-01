-- =============================================================================
-- 026_whatsapp_channel.sql
-- =============================================================================
-- Amac: WhatsApp kanali (Faz 2, v0.1) semasi.
--
-- - conversations.channel: 'web' (mevcut tum satirlar) | 'whatsapp'.
-- - whatsapp_channels: bir botun bagli WhatsApp numarasi (phone_number_id).
--   Sahibi yalnizca okur; yazma service_role (Edge Function) ile.
-- - whatsapp_inbound: gelen mesaj tekrar kaydi (wamid UNIQUE) + isleme durumu.
--   Meta ayni webhook'u tekrar gonderebilir; ikinci kayit NULL doner.
-- - whatsapp_message_type_stats: desteklenmeyen/gelen mesaj turu sayaclari.
-- - whatsapp_turn_locks: sohbet basina tek cevap uretimi (sira kilidi).
-- - RPC'ler yalnizca service_role; SECURITY DEFINER DEGIL.
-- - pg_cron: whatsapp_inbound kayitlari 30 gun sonra silinir.
--
-- Onkosul: 008, 009, 022.
-- =============================================================================

-- ---- conversations.channel ------------------------------------------------------
-- Mevcut satirlar DEFAULT ile 'web' olur. authenticated'in conversations
-- uzerinde tablo duzeyinde SELECT hakki (008) var; kolon bazli grant yok,
-- channel mevcut policy ile okunur.
ALTER TABLE public.conversations
  ADD COLUMN channel TEXT NOT NULL DEFAULT 'web',
  ADD CONSTRAINT conversations_channel_check CHECK (channel IN ('web', 'whatsapp'));

-- ---- whatsapp_channels ----------------------------------------------------------
CREATE TABLE public.whatsapp_channels (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bot_id               UUID        NOT NULL REFERENCES public.bots(id) ON DELETE CASCADE,
  phone_number_id      TEXT        NOT NULL,
  waba_id              TEXT        NOT NULL,
  display_phone_number TEXT,
  status               TEXT        NOT NULL DEFAULT 'active',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ,

  CONSTRAINT whatsapp_channels_status_check CHECK (status IN ('active', 'disabled'))
);

CREATE UNIQUE INDEX uq_whatsapp_channels_phone_number_id
  ON public.whatsapp_channels(phone_number_id)
  WHERE deleted_at IS NULL AND status = 'active';
CREATE INDEX idx_whatsapp_channels_user_id ON public.whatsapp_channels(user_id);
CREATE INDEX idx_whatsapp_channels_bot_id ON public.whatsapp_channels(bot_id);

CREATE TRIGGER set_whatsapp_channels_updated_at
  BEFORE UPDATE ON public.whatsapp_channels
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.whatsapp_channels ENABLE ROW LEVEL SECURITY;

-- Faz 1 kurali: SELECT'te deleted_at filtresi YOK (app layer'da).
CREATE POLICY "whatsapp_channels_select_own" ON public.whatsapp_channels FOR SELECT
  USING (user_id = auth.uid());

GRANT SELECT ON public.whatsapp_channels TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_channels TO service_role;

-- ---- whatsapp_inbound -----------------------------------------------------------
CREATE TABLE public.whatsapp_inbound (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  wamid           TEXT        NOT NULL UNIQUE,
  channel_id      UUID        NOT NULL REFERENCES public.whatsapp_channels(id) ON DELETE CASCADE,
  conversation_id UUID        REFERENCES public.conversations(id) ON DELETE CASCADE,
  message_id      UUID        REFERENCES public.messages(id) ON DELETE CASCADE,
  message_type    TEXT        NOT NULL,
  sent_at         TIMESTAMPTZ NOT NULL,
  status          TEXT        NOT NULL DEFAULT 'pending',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ,

  CONSTRAINT whatsapp_inbound_status_check
    CHECK (status IN ('pending', 'replied', 'ignored', 'failed'))
);

CREATE INDEX idx_whatsapp_inbound_conversation
  ON public.whatsapp_inbound(conversation_id, status, sent_at);
CREATE INDEX idx_whatsapp_inbound_channel_id ON public.whatsapp_inbound(channel_id);
CREATE INDEX idx_whatsapp_inbound_created_at ON public.whatsapp_inbound(created_at);

CREATE TRIGGER set_whatsapp_inbound_updated_at
  BEFORE UPDATE ON public.whatsapp_inbound
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- RLS acik, policy yok: yalnizca service_role.
ALTER TABLE public.whatsapp_inbound ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_inbound TO service_role;

-- ---- whatsapp_message_type_stats ------------------------------------------------
CREATE TABLE public.whatsapp_message_type_stats (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id   UUID        NOT NULL REFERENCES public.whatsapp_channels(id) ON DELETE CASCADE,
  day          DATE        NOT NULL,
  message_type TEXT        NOT NULL,
  count        INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,

  CONSTRAINT whatsapp_message_type_stats_unique UNIQUE (channel_id, day, message_type)
);

CREATE TRIGGER set_whatsapp_message_type_stats_updated_at
  BEFORE UPDATE ON public.whatsapp_message_type_stats
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.whatsapp_message_type_stats ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_message_type_stats TO service_role;

-- ---- whatsapp_turn_locks --------------------------------------------------------
CREATE TABLE public.whatsapp_turn_locks (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID        NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  locked_until    TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);

CREATE TRIGGER set_whatsapp_turn_locks_updated_at
  BEFORE UPDATE ON public.whatsapp_turn_locks
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.whatsapp_turn_locks ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_turn_locks TO service_role;

-- ---- RPC'ler (yalnizca service_role) --------------------------------------------

-- Gelen mesaji kaydeder. Cakisma (ayni wamid) = tekrar -> NULL.
CREATE FUNCTION public.whatsapp_record_inbound(
  p_wamid        TEXT,
  p_channel_id   UUID,
  p_message_type TEXT,
  p_sent_at      TIMESTAMPTZ
) RETURNS UUID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO public.whatsapp_inbound (wamid, channel_id, message_type, sent_at)
  VALUES (p_wamid, p_channel_id, p_message_type, p_sent_at)
  ON CONFLICT (wamid) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Ayni musteri (session_id) icin son 24 saatteki WhatsApp sohbetini dondurur
-- (updated_at yenilenir), yoksa yenisini acar. Es zamanli iki webhook ayni
-- sohbeti ikiye bolmesin diye oturum bazli advisory lock.
CREATE FUNCTION public.whatsapp_conversation(
  p_bot_id     UUID,
  p_session_id TEXT
) RETURNS UUID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_session_id, 0));

  SELECT c.id INTO v_id
  FROM public.conversations c
  WHERE c.bot_id = p_bot_id
    AND c.session_id = p_session_id
    AND c.channel = 'whatsapp'
    AND c.deleted_at IS NULL
    AND c.updated_at > now() - interval '24 hours'
  ORDER BY c.updated_at DESC
  LIMIT 1;

  IF v_id IS NOT NULL THEN
    UPDATE public.conversations SET updated_at = now() WHERE id = v_id;
    RETURN v_id;
  END IF;

  INSERT INTO public.conversations (bot_id, session_id, user_id, title, channel)
  VALUES (p_bot_id, p_session_id, NULL, 'Yeni sohbet', 'whatsapp')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Sohbet basina tek cevap uretimi: kilit bossa (veya suresi dolduysa) alir.
CREATE FUNCTION public.whatsapp_acquire_turn(
  p_conversation_id UUID,
  p_ttl_seconds     INTEGER
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO public.whatsapp_turn_locks AS l (conversation_id, locked_until)
  VALUES (p_conversation_id, now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (conversation_id) DO UPDATE
    SET locked_until = now() + make_interval(secs => p_ttl_seconds)
    WHERE l.locked_until < now()
  RETURNING l.id INTO v_id;
  RETURN v_id IS NOT NULL;
END;
$$;

-- Tur bitince: bekleyen (pending) mesaj varsa kilidi uzatip false ("devam et"),
-- yoksa kilidi birakip true. Kontrol ve birakma tek islemde.
-- Once kilit satiri FOR UPDATE ile tutulur, sonra pending kontrol edilir
-- (READ COMMITTED'da her ifade taze snapshot alir): aksi halde kontrolden
-- sonra commit olan pending satir, acquire kilidi dolu gorup false donerken
-- burada kilit birakilir ve mesaj sahipsiz kalirdi.
-- Sahiplik kontrolu yok: tek cagiran webhook (ertelenen kucuk madde).
CREATE FUNCTION public.whatsapp_release_turn(
  p_conversation_id UUID,
  p_ttl_seconds     INTEGER
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  PERFORM 1 FROM public.whatsapp_turn_locks
    WHERE conversation_id = p_conversation_id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.whatsapp_inbound
    WHERE conversation_id = p_conversation_id AND status = 'pending'
  ) THEN
    UPDATE public.whatsapp_turn_locks
      SET locked_until = now() + make_interval(secs => p_ttl_seconds)
      WHERE conversation_id = p_conversation_id;
    RETURN false;
  END IF;

  UPDATE public.whatsapp_turn_locks
    SET locked_until = '-infinity'
    WHERE conversation_id = p_conversation_id;
  RETURN true;
END;
$$;

-- Mesaj turu sayaci (Istanbul gunu).
CREATE FUNCTION public.whatsapp_count_type(
  p_channel_id   UUID,
  p_message_type TEXT
) RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.whatsapp_message_type_stats AS s (channel_id, day, message_type, count)
  VALUES (p_channel_id, (now() AT TIME ZONE 'Europe/Istanbul')::date, p_message_type, 1)
  ON CONFLICT (channel_id, day, message_type) DO UPDATE
    SET count = s.count + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_record_inbound(TEXT, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_conversation(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_acquire_turn(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_release_turn(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.whatsapp_count_type(UUID, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.whatsapp_record_inbound(TEXT, UUID, TEXT, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_conversation(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_acquire_turn(UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_release_turn(UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_count_type(UUID, TEXT) TO service_role;

-- ---- leads.channel ---------------------------------------------------------------
-- Panel talebin kanalini gostermek ister; widget/WhatsApp sohbetlerinde
-- conversations.user_id NULL oldugu icin RLS (008) join'i bos dondurur. Bu
-- yuzden kanal talebe yazilir. authenticated'in leads SELECT hakki tablo
-- duzeyinde (022); UPDATE hakki yalnizca (status, deleted_at) kalir.
ALTER TABLE public.leads
  ADD COLUMN channel TEXT NOT NULL DEFAULT 'web',
  ADD CONSTRAINT leads_channel_check CHECK (channel IN ('web', 'whatsapp'));

CREATE FUNCTION public.leads_set_channel() RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_channel TEXT;
BEGIN
  IF NEW.conversation_id IS NOT NULL THEN
    SELECT c.channel INTO v_channel
    FROM public.conversations c WHERE c.id = NEW.conversation_id;
    IF v_channel IS NOT NULL THEN
      NEW.channel := v_channel;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER set_leads_channel
  BEFORE INSERT ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.leads_set_channel();

-- ---- 30 gun saklama (gelen mesaj tekrar kaydi) -----------------------------------
SELECT cron.schedule(
  'purge-whatsapp-inbound',
  '37 3 * * *',
  $$DELETE FROM public.whatsapp_inbound WHERE created_at < now() - interval '30 days'$$
);
