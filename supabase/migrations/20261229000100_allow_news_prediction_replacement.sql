-- Repredict replaces the current unlocked prediction for an event/instrument in place.
-- Existing older rows remain untouched; a first prediction still creates version 1.
begin;
drop trigger if exists trg_news_predictions_immutable on public.news_predictions;
comment on table public.news_predictions is
  'The current pre-release prediction for each event and instrument is replaced in place when Repredict is used; existing distinct version rows remain preserved.';
commit;
