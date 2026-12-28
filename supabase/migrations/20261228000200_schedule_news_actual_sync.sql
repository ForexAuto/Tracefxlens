-- Keep saved economic-calendar Actual values synchronized even when the app is not open.
-- The endpoint uses the app's server-side Supabase service role and only persists
-- normalized calendar data; no database credentials are exposed to this request.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'tracefx-news-actual-sync',
  '*/5 * * * *',
  $job$
    select net.http_get(
      url := 'https://tracefxlens.onrender.com/api/news?refresh=1',
      timeout_milliseconds := 15000
    );
  $job$
);
