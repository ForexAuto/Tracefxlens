const endpoint = process.env.TRACEFX_ARCHIVE_COLLECTOR_URL;
const secret = process.env.MARKET_ARCHIVE_CRON_SECRET;

if (!endpoint || !secret) {
  console.error('TRACEFX_ARCHIVE_COLLECTOR_URL and MARKET_ARCHIVE_CRON_SECRET are required.');
  process.exit(1);
}

try {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(150_000),
  });
  const body = await response.text();
  console.log(`Market archive collector returned HTTP ${response.status}: ${body}`);
  if (!response.ok) process.exit(1);
} catch (error) {
  console.error('Market archive collector request failed:', error);
  process.exit(1);
}
