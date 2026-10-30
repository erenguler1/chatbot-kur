-- =============================================================================
-- 024_purge_deleted_records.sql
-- =============================================================================
-- Amac: KVKK - isletme sahibinin panelden sildigi kayitlar saklama suresini
-- beklemeden ilk gece isinde fiziksel olarak silinsin.
--
-- - unanswered_questions: "Yoksay" / "Q&A olarak cevapla" grubu soft-delete
--   eder (020/021). Artik 90 gun degil, ayni gece silinir.
-- - leads: Talepler sekmesindeki "Sil" soft-delete eder (022). Artik 180 gun
--   degil, ayni gece silinir.
-- Saklama suresi (90 / 180 gun) silinmemis kayitlar icin aynen gecerli.
--
-- Not: silinen talepler o gece silinene kadar oturum basina talep sinirina
-- ve "bu sohbette iletilen talepler" listesine sayilmaya devam eder.
--
-- cron.schedule ayni adla cagrilinca mevcut isi gunceller (saat ayni kalir).
--
-- Onkosul: 020, 022.
-- =============================================================================

SELECT cron.schedule(
  'purge-unanswered-questions',
  '17 3 * * *',
  $$DELETE FROM public.unanswered_questions WHERE deleted_at IS NOT NULL OR created_at < now() - interval '90 days'$$
);

SELECT cron.schedule(
  'purge-leads',
  '27 3 * * *',
  $$DELETE FROM public.leads WHERE deleted_at IS NOT NULL OR created_at < now() - interval '180 days'$$
);
