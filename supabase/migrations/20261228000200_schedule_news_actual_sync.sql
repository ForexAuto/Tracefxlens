-- Keep saved economic-calendar Actual values synchronized even when the app is not open.
-- The private sync secret is provisioned separately in Supabase Vault and Render.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'tracefx-news-actual-sync',
  '*/5 * * * *',
  $job$
    select net.http_get(
      url := 'https://tracefxlens.onrender.com/api/news/sync',
      headers := jsonb_build_object(
        'x-tracefx-sync-secret',
        (select decrypted_secret from vault.decrypted_secrets where name = 'tracefx_news_sync_secret')
      ),
      timeout_milliseconds := 15000
    );
  $job$
);
