import { MODEL_CATALOG } from '@/lib/model-catalog';
import { fetchNormalizedMacroCalendar } from '@/lib/forex-factory-adapter';
import { analyzeMarketStructure } from '@/lib/live-market-structure';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { hasXkiroApiKey, XKIRO_QWEN_MAX_MODEL } from '@/lib/xkiro';
import { hasOpenAIApiKey, OPENAI_SOL_MODEL, OPENAI_ASTRA_MODEL } from '@/lib/openai';
import { hasGeminiApiKey, GEMINI_FALLBACK_MODEL } from '@/lib/gemini';
import { hasCloudflareCredentials } from '@/lib/cloudflare-ai';

type SignalRow = {
  id: string;
  pair: string;
  timeframe: string;
  signal_type: string;
  model_route: string | null;
  signal_confidence: number | null;
  current_market_price: string | null;
  entry_price: string | null;
  stop_loss: string | null;
  take_profit_1: string | null;
  take_profit_2: string | null;
  take_profit_3: string | null;
  risk_reward_ratio: string | null;
  outcome: string | null;
  confidence_summary: string | null;
  created_at: string;
};

type SignalDetailRow = SignalRow & {
  execution_category: string | null;
  market_structure: string | null;
  entry_trigger_note: string | null;
  invalidation_condition: string | null;
  technical_rationale: unknown;
  key_levels: unknown;
  ai_win_probability: number | null;
  preferred_take_profit: number | null;
  preferred_take_profit_reason: string | null;
  order_type: string | null;
};

type JournalRow = {
  id: string;
  journal_number: number;
  pair: string;
  timeframe: string;
  signal_type: string;
  status: string;
  created_at: string;
  trade_result: Record<string, unknown> | null;
  trade_execution: Record<string, unknown> | null;
  trading_session: Record<string, unknown> | null;
  order_fill: Record<string, unknown> | null;
  planned_entry: string | number | null;
  stop_loss: string | number | null;
  risk_reward_ratio: string | number | null;
};

let client: SupabaseClient | null | undefined;

function getWorkspaceClient(): { db: SupabaseClient; ownerId: string } {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const ownerId = (process.env.TRACEFX_OWNER_ID || '').trim();

  if (!url.startsWith('https://') || !key || key.startsWith('MY_SUPABASE_')) {
    throw new Error('Jarvas workspace access requires the server-side Supabase URL and service key.');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId)) {
    throw new Error('Jarvas workspace access requires a valid TRACEFX_OWNER_ID.');
  }

  if (!client) {
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return { db: client, ownerId };
}

export async function getJarvasRecentSignals(limit = 8): Promise<SignalRow[]> {
  const { db, ownerId } = getWorkspaceClient();
  const { data, error } = await db
    .from('signal_history')
    .select('id,pair,timeframe,signal_type,model_route,signal_confidence,current_market_price,entry_price,stop_loss,take_profit_1,take_profit_2,take_profit_3,risk_reward_ratio,outcome,confidence_summary,created_at')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 20));
  if (error) throw error;
  return (data || []) as SignalRow[];
}

export async function getJarvasSignalDetail(pair?: string, timeframe?: string): Promise<SignalDetailRow | null> {
  const { db, ownerId } = getWorkspaceClient();
  let query = db
    .from('signal_history')
    .select('id,pair,timeframe,signal_type,model_route,signal_confidence,current_market_price,entry_price,stop_loss,take_profit_1,take_profit_2,take_profit_3,risk_reward_ratio,outcome,confidence_summary,created_at,execution_category,market_structure,entry_trigger_note,invalidation_condition,technical_rationale,key_levels,ai_win_probability,preferred_take_profit,preferred_take_profit_reason,order_type')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })
    .limit(20);

  if (pair) query = query.ilike('pair', pair);
  if (timeframe) query = query.ilike('timeframe', timeframe);

  const { data, error } = await query;
  if (error) throw error;
  return ((data || []) as SignalDetailRow[])[0] || null;
}

function formatStructuredText(value: unknown, max = 700): string {
  if (typeof value === 'string') return safeText(value, max);
  if (Array.isArray(value)) return value.map((item) => formatStructuredText(item, max)).filter(Boolean).join('\n\n').slice(0, max);
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${safeText(key, 50)}: ${formatStructuredText(item, 160)}`)
      .filter((line) => !line.endsWith(': '))
      .join('\n')
      .slice(0, max);
  }
  return '';
}

export function formatJarvasSignalDetail(row: SignalDetailRow | null): string {
  if (!row) return '🔎  SIGNAL NOT FOUND\n\nNo matching saved signal was found. Try /signal or /signal XAUUSD.';
  const confidence = row.signal_confidence === null ? '—' : `${row.signal_confidence}%`;
  const winProbability = row.ai_win_probability === null ? 'Not provided' : `${row.ai_win_probability}%`;
  const preferredTarget = row.preferred_take_profit ? `TP${row.preferred_take_profit}` : 'Not specified';

  const setup = [
    `💱 Pair: ${row.pair}   ·   ⏱️ Timeframe: ${row.timeframe}`,
    `🧭 Direction: ${row.signal_type}`,
    `⚙️ Execution: ${row.execution_category || row.order_type || 'Not specified'}`,
  ].join('\n');

  const prices = [
    `📍 Market: ${safeText(row.current_market_price) || '—'}`,
    `🎯 Entry: ${safeText(row.entry_price) || '—'}`,
    `🛡️ Stop loss: ${safeText(row.stop_loss) || '—'}`,
    `🏁 TP1: ${safeText(row.take_profit_1) || '—'}`,
    `🏁 TP2: ${safeText(row.take_profit_2) || '—'}`,
    `🏁 TP3: ${safeText(row.take_profit_3) || '—'}`,
    `⚖️ Risk/reward: ${safeText(row.risk_reward_ratio) || '—'}`,
    `⭐ Preferred target: ${preferredTarget}`,
  ].join('\n');

  const quality = [
    `📊 Signal confidence: ${confidence}`,
    `🧠 AI win probability: ${winProbability}`,
    `🤖 Model: ${safeText(row.model_route) || 'Not recorded'}`,
  ].join('\n');

  const analysis = [
    row.market_structure ? `🏗️ Market structure: ${safeText(row.market_structure, 280)}` : '',
    row.entry_trigger_note ? `🚦 Entry trigger: ${safeText(row.entry_trigger_note, 350)}` : '',
    row.invalidation_condition ? `⛔ Invalidation: ${safeText(row.invalidation_condition, 350)}` : '',
    row.preferred_take_profit_reason ? `🎯 Target rationale: ${safeText(row.preferred_take_profit_reason, 280)}` : '',
  ].filter(Boolean).join('\n');

  return [
    `📊  SAVED SIGNAL  ·  ${row.signal_type} ${row.pair}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '**TRADE SETUP**',
    setup,
    '',
    '**PRICE LEVELS**',
    prices,
    '',
    '**SIGNAL QUALITY**',
    quality,
    analysis ? '**MARKET READ**' : '',
    analysis,
    '',
    `🕒 Saved: ${dateLabel(row.created_at)}`,
  ].filter((line, index, all) => line !== '' || (index > 0 && index < all.length - 1)).join('\n');
}

type JarvasLiveMarketSnapshot = {
  pair: string;
  timeframe: string;
  lastPrice: number;
  previousClose: number;
  changePercent: number;
  candleTimestamp: number;
  ageSeconds: number;
  stale: boolean;
  candleCount: number;
  structure: ReturnType<typeof analyzeMarketStructure>;
};

const JARVAS_LIVE_INTERVALS: Record<string, { interval: string; ms: number }> = {
  M1: { interval: '1m', ms: 60_000 }, M5: { interval: '5m', ms: 300_000 },
  M15: { interval: '15m', ms: 900_000 }, M30: { interval: '30m', ms: 1_800_000 },
  H1: { interval: '1h', ms: 3_600_000 }, H4: { interval: '4h', ms: 14_400_000 },
  D1: { interval: '1d', ms: 86_400_000 },
};

export async function getJarvasLiveMarket(pairInput: string, timeframeInput: string): Promise<JarvasLiveMarketSnapshot> {
  const pair = pairInput.trim().toUpperCase().replace(/\s+/g, '');
  const timeframe = timeframeInput.trim().toUpperCase();
  const interval = JARVAS_LIVE_INTERVALS[timeframe];
  const symbol = pair.replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{3,20}$/.test(symbol) || !interval) {
    throw new Error('Use a supported pair and timeframe, for example /live-market XAUUSD H1.');
  }

  const url = new URL('https://biquote.io/api/' + encodeURIComponent(symbol) + '/ohlc');
  url.searchParams.set('interval', interval.interval);
  url.searchParams.set('limit', '200');
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  const payload = await response.json().catch(() => null) as { bars?: Record<string, unknown>[]; message?: string } | null;
  if (!response.ok) throw new Error(payload?.message || 'The live market feed is temporarily unavailable for ' + pair + '.');
  const candles = (Array.isArray(payload?.bars) ? payload.bars : []).map((bar) => ({
    timestamp: Date.parse(String(bar.openTime || '')),
    open: Number(bar.open), high: Number(bar.high), low: Number(bar.low),
    close: Number(bar.close), volume: Number(bar.tickVolume || 0),
  })).filter((bar) =>
    Number.isFinite(bar.timestamp) &&
    [bar.open, bar.high, bar.low, bar.close].every((value) => Number.isFinite(value) && value > 0) &&
    bar.high >= Math.max(bar.open, bar.close, bar.low) &&
    bar.low <= Math.min(bar.open, bar.close, bar.high)
  ).sort((a, b) => a.timestamp - b.timestamp).slice(-200);

  if (candles.length < 30) throw new Error('Not enough valid live candles are available for ' + pair + ' ' + timeframe + '.');
  const last = candles[candles.length - 1];
  const previous = candles[Math.max(0, candles.length - 2)];
  const ageMs = Math.max(0, Date.now() - last.timestamp);
  const structure = analyzeMarketStructure(candles);
  if (!structure) throw new Error('Market structure is not yet available for this chart.');
  return {
    pair, timeframe, lastPrice: last.close, previousClose: previous.close,
    changePercent: previous.close ? ((last.close - previous.close) / previous.close) * 100 : 0,
    candleTimestamp: last.timestamp, ageSeconds: Math.round(ageMs / 1000),
    stale: ageMs > interval.ms * 3, candleCount: candles.length, structure,
  };
}

export function formatJarvasLiveMarket(snapshot: JarvasLiveMarketSnapshot): string {
  const precision = snapshot.pair.includes('JPY') ? 3 : snapshot.pair.includes('XAU') ? 2 : snapshot.pair.includes('BTC') ? 2 : 5;
  const price = (value: number) => value.toFixed(precision);
  const direction = snapshot.changePercent > 0 ? '▲' : snapshot.changePercent < 0 ? '▼' : '•';
  const change = (snapshot.changePercent > 0 ? '+' : '') + snapshot.changePercent.toFixed(3) + '%';
  const structure = snapshot.structure!;
  const findings = structure.findings
    .filter((finding) => ['BOS', 'CHoCH', 'Liquidity sweep', 'FVG', 'IFVG', 'BPR', 'Order Block', 'Equal highs', 'Equal lows'].includes(finding.kind))
    .slice(0, 7)
    .map((finding) => {
      const zone = finding.zoneLow !== undefined && finding.zoneHigh !== undefined
        ? ' · ' + price(finding.zoneLow) + '–' + price(finding.zoneHigh)
        : finding.price !== undefined ? ' · ' + price(finding.price) : '';
      const age = finding.timestamp ? ' · ' + formatEatDate(finding.timestamp) : '';
      return '🔹 ' + finding.kind + '  |  ' + finding.direction + zone + age;
    });
  const freshness = snapshot.stale ? '⚠️ DELAYED / STALE FEED' : '🟢 FEED RECENT';
  return [
    '📡  TRACEFX LIVE MARKET',
    '━━━━━━━━━━━━━━━━━━━━',
    '💱  ' + snapshot.pair + '   ·   ⏱️  ' + snapshot.timeframe,
    '',
    '💰  ' + price(snapshot.lastPrice),
    direction + '  ' + change + '  vs previous candle close',
    '',
    '🧭  MARKET STRUCTURE',
    'Bias: ' + structure.bias,
    'Swing high: ' + (structure.swingHigh === null ? '—' : price(structure.swingHigh)),
    'Swing low: ' + (structure.swingLow === null ? '—' : price(structure.swingLow)),
    '',
    '🔎  RECENT STRUCTURE EVENTS',
    findings.length ? findings.join('\n\n') : 'No notable recent structure events detected.',
    '',
    '🕯️  ' + snapshot.candleCount + ' candles analysed',
    freshness + ' · Last candle: ' + formatEatDate(snapshot.candleTimestamp) + ' EAT',
  ].join('\n');
}

export async function getJarvasRecentTrades(limit = 8): Promise<JournalRow[]> {
  const { db, ownerId } = getWorkspaceClient();
  const { data, error } = await db
    .from('trace_journal')
    .select('id,journal_number,pair,timeframe,signal_type,status,created_at,trade_result:payload->tradeResult,trade_execution:payload->tradeExecution,trading_session:payload->tradingSession,order_fill:payload->orderFill,planned_entry:payload->entryPrice,stop_loss:payload->stopLoss,risk_reward_ratio:payload->riskRewardRatio')
    .eq('owner_id', ownerId)
    .order('journal_number', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 1000));
  if (error) throw error;
  return (data || []) as JournalRow[];
}

export async function getJarvasPerformance() {
  const { db, ownerId } = getWorkspaceClient();
  const [signalsResult, tradesResult] = await Promise.all([
    db.from('signal_history').select('signal_type').eq('owner_id', ownerId).limit(1000),
    db.from('trace_journal').select('status,payload').eq('owner_id', ownerId).order('journal_number', { ascending: false }).limit(1000),
  ]);
  if (signalsResult.error) throw signalsResult.error;
  if (tradesResult.error) throw tradesResult.error;
  const signals = signalsResult.data || [];
  const trades = tradesResult.data || [];
  const wins = trades.filter((row) => row.status === 'WON').length;
  const losses = trades.filter((row) => row.status === 'LOST').length;
  const decided = wins + losses;
  const totals: Record<string, number> = {};
  for (const row of trades) {
    const payload = row.payload && typeof row.payload === 'object' ? row.payload as Record<string, any> : {};
    const result = payload.tradeResult && typeof payload.tradeResult === 'object' ? payload.tradeResult : {};
    if (typeof result.amount === 'number' && Number.isFinite(result.amount)) {
      const currency = safeText(result.currency, 8) || 'USD';
      totals[currency] = (totals[currency] || 0) + result.amount;
    }
  }
  return {
    savedSignals: signals.length,
    buySignals: signals.filter((row) => row.signal_type === 'BUY').length,
    sellSignals: signals.filter((row) => row.signal_type === 'SELL').length,
    holdSignals: signals.filter((row) => row.signal_type === 'HOLD').length,
    journalTrades: trades.length,
    openTrades: trades.filter((row) => row.status === 'OPEN').length,
    pendingOrders: trades.filter((row) => row.status === 'PENDING').length,
    journalWins: wins, journalLosses: losses, decided,
    winRate: decided ? Math.round(wins / decided * 100) : null,
    profitByCurrency: totals,
  };
}

export async function getJarvasTradeInsights() {
  const rows = await getJarvasRecentTrades(1000);
  const closed = rows.filter((row) => row.status === 'WON' || row.status === 'LOST');
  const pairStats = new Map<string, { wins: number; losses: number }>();
  const sessionStats = new Map<string, { wins: number; losses: number }>();
  for (const row of closed) {
    const pair = safeText(row.pair, 24) || 'Unknown';
    const pairEntry = pairStats.get(pair) || { wins: 0, losses: 0 };
    pairEntry[row.status === 'WON' ? 'wins' : 'losses']++;
    pairStats.set(pair, pairEntry);
    const snapshot = row.trading_session;
    const activeSessions = snapshot && Array.isArray(snapshot.activeSessions)
      ? snapshot.activeSessions.map((value) => safeText(value, 30)).filter(Boolean)
      : [];
    const headline = snapshot ? safeText(snapshot.headline, 120) : '';
    const stateKind = snapshot ? safeText(snapshot.stateKind, 40).toLowerCase() : '';
    const sessions = activeSessions.length
      ? [...new Set(activeSessions)]
      : stateKind === 'rollover' || /between sessions/i.test(headline)
        ? ['Between Sessions']
        : headline
          ? [headline.replace(/^FX Market Open\\s*[·-]\\s*/i, '').trim() || 'Unclassified Session']
          : [];
    for (const session of sessions) {
      const entry = sessionStats.get(session) || { wins: 0, losses: 0 };
      entry[row.status === 'WON' ? 'wins' : 'losses']++;
      sessionStats.set(session, entry);
    }
  }
  const rank = (map: Map<string, { wins: number; losses: number }>) =>
    [...map.entries()].map(([name, value]) => ({ name, ...value, total: value.wins + value.losses, rate: Math.round(value.wins / (value.wins + value.losses) * 100) }))
      .sort((a, b) => b.rate - a.rate || b.total - a.total);
  return { total: rows.length, closed: closed.length, pairs: rank(pairStats), sessions: rank(sessionStats), recent: rows.slice(0, 8) };
}

export function formatJarvasTradeInsights(data: Awaited<ReturnType<typeof getJarvasTradeInsights>>) {
  const pairLines = data.pairs.length ? data.pairs.slice(0, 5).map((item) =>
    `• ${item.name}: ${item.rate}% win rate (${item.wins}W / ${item.losses}L; ${item.total} closed)`) : ['• Not enough closed trades by pair yet.'];
  const sessionLines = data.sessions.length ? data.sessions.slice(0, 5).map((item) =>
    `• ${item.name}: ${item.rate}% (${item.wins}W / ${item.losses}L)`) : ['• Session data is not recorded in the available journal entries.'];
  return [
    '🧩  TRACEFX TRADE INSIGHTS', '━━━━━━━━━━━━━━━━━━━━',
    `📚 Journal sample: ${data.total} trades · ${data.closed} closed`, '',
    '🏆  PERFORMANCE BY PAIR', ...pairLines, '',
    '🕒  PERFORMANCE BY SESSION', ...sessionLines, '',
  ].join('\n');
}

type JarvasRiskItem = { journalNumber: number; pair: string; status: string; detail: string };

export async function getJarvasRiskIntelligence() {
  const rows = await getJarvasRecentTrades(1000);
  const toPositiveNumber = (value: unknown): number | null => {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/,/g, '').trim()) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  };
  let missingStopLoss = 0;
  let missingRiskReward = 0;
  let missingEntry = 0;
  let fillComparisons = 0;
  let totalFillDeviation = 0;
  let executionRecorded = 0;
  let executionIncomplete = 0;
  let totalLots = 0;
  let totalPositions = 0;
  let lotRecords = 0;
  const issues: JarvasRiskItem[] = [];
  const fillReviews: JarvasRiskItem[] = [];

  for (const row of rows) {
    const entry = toPositiveNumber(row.planned_entry);
    const stop = toPositiveNumber(row.stop_loss);
    const rrRecorded = row.risk_reward_ratio !== null && row.risk_reward_ratio !== undefined && String(row.risk_reward_ratio).trim() !== '';
    const fill = row.order_fill && typeof row.order_fill === 'object'
      ? toPositiveNumber(row.order_fill.fillPrice) : null;
    const execution = row.trade_execution;
    if (!entry) missingEntry++;
    if (!stop) {
      missingStopLoss++;
      issues.push({ journalNumber: row.journal_number, pair: row.pair, status: row.status, detail: 'Stop loss not recorded' });
    }
    if (!rrRecorded) {
      missingRiskReward++;
      if (issues.length < 8) issues.push({ journalNumber: row.journal_number, pair: row.pair, status: row.status, detail: 'Risk/reward ratio not recorded' });
    }
    if (fill && entry) {
      const deviation = Math.abs((fill - entry) / entry) * 100;
      fillComparisons++;
      totalFillDeviation += deviation;
      fillReviews.push({
        journalNumber: row.journal_number, pair: row.pair, status: row.status,
        detail: 'Planned ' + entry + ' → Fill ' + fill + ' (' + deviation.toFixed(2) + '% difference)',
      });
    }
    if (execution && typeof execution === 'object') {
      const lot = toPositiveNumber(execution.usedLotSize);
      const positions = toPositiveNumber(execution.numberOfPositions);
      if (lot && positions) {
        executionRecorded++;
        lotRecords++;
        totalLots += lot * positions;
        totalPositions += positions;
      } else {
        executionIncomplete++;
      }
    } else if (['WON', 'LOST', 'CLOSED'].includes(row.status)) {
      executionIncomplete++;
    }
  }

  return {
    total: rows.length, missingEntry, missingStopLoss, missingRiskReward,
    fillComparisons, averageFillDeviation: fillComparisons ? totalFillDeviation / fillComparisons : null,
    executionRecorded, executionIncomplete, totalLotPositions: totalLots,
    totalPositions, lotRecords,
    issues: issues.slice(0, 8), fillReviews: fillReviews.slice(0, 5),
  };
}

export function formatJarvasRiskIntelligence(data: Awaited<ReturnType<typeof getJarvasRiskIntelligence>>) {
  const issueLines = data.issues.length
    ? data.issues.map((item) => '• #' + item.journalNumber + ' ' + item.pair + ' · ' + item.status + '\n  ' + item.detail)
    : ['• No missing stop-loss or risk/reward fields found in the scanned journal records.'];
  const fillLines = data.fillReviews.length
    ? data.fillReviews.map((item) => '• #' + item.journalNumber + ' ' + item.pair + '\n  ' + item.detail)
    : ['• No planned-entry versus actual-fill comparisons are available yet.'];
  const avgDeviation = data.averageFillDeviation === null ? 'Not available' : data.averageFillDeviation.toFixed(2) + '%';
  return [
    '🛡️  TRACEFX RISK INTELLIGENCE',
    '━━━━━━━━━━━━━━━━━━━━',
    '📚  JOURNAL COVERAGE',
    'Records scanned: ' + data.total,
    'Missing entry: ' + data.missingEntry,
    'Missing stop loss: ' + data.missingStopLoss,
    'Missing risk/reward: ' + data.missingRiskReward,
    '',
    '⚖️  EXECUTION REVIEW',
    'Recorded fill comparisons: ' + data.fillComparisons,
    'Average entry-to-fill difference: ' + avgDeviation,
    '',
    '📦  RECORDED POSITION SIZING',
    'Trades with complete sizing: ' + data.executionRecorded,
    'Incomplete/missing closed-trade sizing: ' + data.executionIncomplete,
    'Recorded total lots across positions: ' + (data.lotRecords ? data.totalLotPositions.toLocaleString('en-US', { maximumFractionDigits: 4 }) : 'Not available'),
    'Recorded position count: ' + (data.lotRecords ? data.totalPositions : 'Not available'),
    '',
    '🔎  RISK DATA FLAGS',
    ...issueLines,
    '',
    '📍  PLANNED ENTRY VS FILL',
    ...fillLines,
    '',
  ].join('\n');
}


type JarvasQualityIssue = { area: string; record: string; detail: string };

export async function getJarvasDataQuality() {
  const { db, ownerId } = getWorkspaceClient();
  const [signalsResult, journalResult] = await Promise.all([
    db.from('signal_history').select('id,pair,timeframe,signal_type,model_route,signal_confidence,current_market_price,entry_price,stop_loss,take_profit_1,take_profit_2,take_profit_3,risk_reward_ratio,created_at').eq('owner_id', ownerId).order('created_at', { ascending: false }).limit(1000),
    db.from('trace_journal').select('id,journal_number,pair,timeframe,signal_type,status,created_at,payload').eq('owner_id', ownerId).order('journal_number', { ascending: false }).limit(1000),
  ]);
  if (signalsResult.error) throw signalsResult.error;
  if (journalResult.error) throw journalResult.error;
  const signals = signalsResult.data || [];
  const journal = journalResult.data || [];
  const issues: JarvasQualityIssue[] = [];
  const counts = { signalMissingCore: 0, signalInvalidValues: 0, signalDuplicates: 0, journalMissingCore: 0, journalInvalidValues: 0, journalDuplicates: 0, journalPayloadIssues: 0 };
  const add = (area: string, record: string, detail: string) => { if (issues.length < 12) issues.push({ area, record, detail }); };
  const validPrice = (value: unknown) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const parsed = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
    return Number.isFinite(parsed) && parsed > 0 ? true : false;
  };
  const signalKeys = new Set<string>();
  for (const row of signals) {
    const record = String(row.pair || 'Unknown') + ' ' + String(row.timeframe || '—');
    if (!safeText(row.pair, 24) || !safeText(row.timeframe, 12) || !safeText(row.signal_type, 16)) {
      counts.signalMissingCore++; add('Signal History', record, 'Pair, timeframe, or signal type is missing');
    }
    if (!['BUY', 'SELL', 'HOLD'].includes(String(row.signal_type || '').toUpperCase())) {
      counts.signalInvalidValues++; add('Signal History', record, 'Unrecognized signal type: ' + safeText(row.signal_type, 24));
    }
    if (row.signal_confidence !== null && row.signal_confidence !== undefined && (!Number.isFinite(Number(row.signal_confidence)) || Number(row.signal_confidence) < 0 || Number(row.signal_confidence) > 100)) {
      counts.signalInvalidValues++; add('Signal History', record, 'Confidence is outside the 0–100 range');
    }
    for (const [label, value] of [['market price', row.current_market_price], ['entry', row.entry_price], ['stop loss', row.stop_loss], ['TP1', row.take_profit_1], ['TP2', row.take_profit_2], ['TP3', row.take_profit_3]] as const) {
      if (value !== null && value !== undefined && String(value).trim() !== '' && validPrice(value) === false) {
        counts.signalInvalidValues++; add('Signal History', record, label + ' is not a valid positive price');
      }
    }
    const fingerprint = [row.pair, row.timeframe, row.signal_type, row.created_at].map((value) => String(value || '').trim().toUpperCase()).join('|');
    if (fingerprint && signalKeys.has(fingerprint)) { counts.signalDuplicates++; add('Signal History', record, 'Repeated pair/timeframe/type/timestamp fingerprint'); }
    signalKeys.add(fingerprint);
  }
  const journalKeys = new Set<string>();
  const journalNumbers = new Set<number>();
  const validStatuses = ['OPEN', 'PENDING', 'WON', 'LOST', 'CLOSED'];
  for (const row of journal) {
    const record = '#' + String(row.journal_number ?? '—') + ' ' + String(row.pair || 'Unknown');
    if (!safeText(row.pair, 24) || !safeText(row.timeframe, 12) || !safeText(row.signal_type, 16) || !safeText(row.status, 20)) {
      counts.journalMissingCore++; add('Trace Journal', record, 'Pair, timeframe, signal type, or status is missing');
    }
    if (!validStatuses.includes(String(row.status || '').toUpperCase())) {
      counts.journalInvalidValues++; add('Trace Journal', record, 'Unrecognized status: ' + safeText(row.status, 24));
    }
    if (!['BUY', 'SELL', 'HOLD'].includes(String(row.signal_type || '').toUpperCase())) {
      counts.journalInvalidValues++; add('Trace Journal', record, 'Unrecognized signal type: ' + safeText(row.signal_type, 24));
    }
    const payload = row.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      counts.journalPayloadIssues++; add('Trace Journal', record, 'Trade payload is missing or is not a structured object');
    } else {
      const result = (payload as Record<string, unknown>).tradeResult;
      if (result !== undefined && result !== null && (typeof result !== 'object' || Array.isArray(result))) {
        counts.journalPayloadIssues++; add('Trace Journal', record, 'Trade result payload has an unexpected format');
      }
    }
    const number = Number(row.journal_number);
    if (Number.isFinite(number)) {
      if (journalNumbers.has(number)) { counts.journalDuplicates++; add('Trace Journal', record, 'Journal number appears more than once'); }
      journalNumbers.add(number);
    }
    const fingerprint = [row.pair, row.timeframe, row.signal_type, row.created_at].map((value) => String(value || '').trim().toUpperCase()).join('|');
    if (fingerprint && journalKeys.has(fingerprint)) { counts.journalDuplicates++; add('Trace Journal', record, 'Repeated pair/timeframe/type/timestamp fingerprint'); }
    journalKeys.add(fingerprint);
  }
  return { signalCount: signals.length, journalCount: journal.length, counts, totalIssues: Object.values(counts).reduce((sum, value) => sum + value, 0), examples: issues };
}

export function formatJarvasDataQuality(data: Awaited<ReturnType<typeof getJarvasDataQuality>>) {
  const lines = data.examples.length ? data.examples.map((item) => '• ' + item.area + ' · ' + item.record + '\n  ' + item.detail) : ['• No data-quality flags were detected in the scanned records.'];
  const countLines = [
    ['Signal History · missing core fields', data.counts.signalMissingCore],
    ['Signal History · invalid values', data.counts.signalInvalidValues],
    ['Signal History · duplicate fingerprints', data.counts.signalDuplicates],
    ['Trace Journal · missing core fields', data.counts.journalMissingCore],
    ['Trace Journal · invalid values', data.counts.journalInvalidValues],
    ['Trace Journal · duplicate records', data.counts.journalDuplicates],
    ['Trace Journal · payload issues', data.counts.journalPayloadIssues],
  ].filter(([, count]) => Number(count) > 0).map(([label, count]) => '• ' + label + ': ' + count);
  return [
    '🧪  TRACEFX DATA QUALITY', '━━━━━━━━━━━━━━━━━━━━',
    '📚  RECORDS SCANNED', 'Signal History: ' + data.signalCount, 'Trace Journal: ' + data.journalCount, '',
    '📊  QUALITY SUMMARY', 'Detected flags: ' + data.totalIssues,
    ...(countLines.length ? countLines : ['• No missing, invalid, or duplicate patterns detected.']), '',
    '🔎  RECORDS TO REVIEW', ...lines, '',
    'ℹ️  Read-only audit · Latest 1,000 records per source',
  ].join('\n');
}

export function formatJarvasTradeReview(data: Awaited<ReturnType<typeof getJarvasTradeInsights>>) {
  const rows = data.recent;
  const wins = rows.filter((row) => row.status === 'WON').length;
  const losses = rows.filter((row) => row.status === 'LOST').length;
  const unresolved = rows.filter((row) => row.status !== 'WON' && row.status !== 'LOST').length;
  const entries = rows.map((row) => {
    const result = row.trade_result;
    const pnl = result && typeof result.amount === 'number' ? ` · P/L ${result.amount} ${safeText(result.currency, 8) || 'USD'}` : '';
    return `• #${row.journal_number} ${row.signal_type} ${row.pair} ${row.timeframe} — ${row.status}${pnl}`;
  });
  return [
    '📝  TRACEFX TRADE REVIEW', '━━━━━━━━━━━━━━━━━━━━',
    `📌 Recent sample: ${rows.length} trades · ${wins} WON · ${losses} LOST · ${unresolved} unresolved`, '',
    '🔍  RECENT TRADE RECORDS', ...(entries.length ? entries : ['• No journal trades are recorded yet.']), '',
  ].join('\n');
}

function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-GB', { timeZone: 'Africa/Kampala' });
}

function safeText(value: unknown, max = 180): string {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').slice(0, max) : '';
}

export function formatJarvasSignals(rows: SignalRow[]): string {
  if (!rows.length) return 'No saved signals were found in Signal History.';
  return rows.map((row, index) => {
    const outcome = row.outcome || 'UNRESOLVED';
    const confidence = typeof row.signal_confidence === 'number' ? ` · Confidence ${row.signal_confidence}%` : '';
    const route = row.model_route ? ` · Model ${row.model_route}` : '';
    return `${index + 1}. ${row.signal_type} ${row.pair} · ${row.timeframe}\nEntry: ${safeText(row.entry_price) || '—'} · SL: ${safeText(row.stop_loss) || '—'} · TP1: ${safeText(row.take_profit_1) || '—'}\nOutcome: ${outcome}${confidence}${route}\nSaved: ${dateLabel(row.created_at)}`;
  }).join('\n\n');
}

export function formatJarvasTrades(rows: JournalRow[]): string {
  if (!rows.length) return 'No trades were found in Trace Journal.';
  return rows.map((row, index) => {
    const result = row.trade_result;
    const execution = row.trade_execution;
    const fill = row.order_fill;
    const amount = result && typeof result.amount === 'number'
      ? ` · P/L ${result.amount} ${safeText(result.currency, 8) || 'USD'}`
      : '';
    const lot = execution && typeof execution.usedLotSize === 'number'
      ? ` · Lot ${execution.usedLotSize}`
      : '';
    const fillPrice = fill && fill.fillPrice != null ? ` · Fill ${safeText(String(fill.fillPrice), 30)}` : '';
    return `${index + 1}. #${row.journal_number} ${row.signal_type} ${row.pair} · ${row.timeframe}\nStatus: ${row.status}${amount}${lot}${fillPrice}\nLogged: ${dateLabel(row.created_at)}`;
  }).join('\n\n');
}

export function formatJarvasPerformance(stats: Awaited<ReturnType<typeof getJarvasPerformance>>): string {
  const rate = stats.winRate === null ? 'Not enough closed journal trades' : `${stats.winRate}%`;
  const pnl = Object.entries(stats.profitByCurrency).map(([currency, amount]) =>
    `• ${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency}`);
  return [
    '📊  TRACEFX PERFORMANCE', '━━━━━━━━━━━━━━━━━━━━',
    '📚  SIGNAL ACTIVITY',
    `Saved signals: ${stats.savedSignals}`,
    `BUY ${stats.buySignals}  ·  SELL ${stats.sellSignals}  ·  HOLD ${stats.holdSignals}`, '',
    '🏁  JOURNAL RESULTS',
    `Closed: ${stats.decided}  ·  WON: ${stats.journalWins}  ·  LOST: ${stats.journalLosses}`,
    `Win rate: ${rate}`,
    `Still active: ${stats.openTrades} open  ·  ${stats.pendingOrders} pending`, '',
    '💰  RECORDED NET P/L', ...(pnl.length ? pnl : ['• No numeric P/L amounts recorded yet.']), '',
  ].join('\n');
}


export function formatJarvasModelList() {
  const models = MODEL_CATALOG.map((model, index) => `${index + 1}. ${model.name}`);
  return [
    '🧠  TRACEFX AVAILABLE MODELS',
    '━━━━━━━━━━━━━━━━━━━━',
    ...models,
  ].join('\n');
}


type SavedNewsPredictionRow = {
  event_title: string;
  event_timestamp: string;
  version: number;
  status: string;
  generated_at: string;
  prediction_json: Record<string, any> | null;
};

function formatEatDate(value: number | string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('en-GB', {
    timeZone: 'Africa/Kampala',
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}


type JarvasReadableDataset = { table: string; label: string; ownerScoped: boolean; orderBy: string; aliases: string[] };
const JARVAS_READABLE_DATASETS: JarvasReadableDataset[] = [
  { table: 'news_calendar_events', label: 'Saved News Events', ownerScoped: false, orderBy: 'updated_at', aliases: ['saved events', 'calendar events', 'news events', 'events'] },
  { table: 'news_predictions', label: 'Saved News Predictions', ownerScoped: true, orderBy: 'generated_at', aliases: ['predictions', 'news predictions', 'saved predictions'] },
  { table: 'news_prediction_evaluations', label: 'News Prediction Evaluations', ownerScoped: true, orderBy: 'evaluated_at', aliases: ['evaluations', 'prediction evaluations', 'news evaluations', 'scores'] },
  { table: 'historical_news_releases', label: 'Historical News Releases', ownerScoped: true, orderBy: 'event_timestamp', aliases: ['historical releases', 'historical news', 'actual releases', 'release history'] },
  { table: 'signal_history', label: 'Signal History', ownerScoped: true, orderBy: 'created_at', aliases: ['signals', 'signal history', 'saved signals'] },
  { table: 'trace_journal', label: 'Trace Journal', ownerScoped: true, orderBy: 'journal_number', aliases: ['journal', 'trades', 'trade journal', 'trace journal'] },
  { table: 'signal_pair_breakdown', label: 'Signal Performance by Pair', ownerScoped: false, orderBy: 'pair', aliases: ['pair breakdown', 'performance by pair', 'signal pair breakdown'] },
  { table: 'signal_performance_summary', label: 'Signal Performance Summary', ownerScoped: false, orderBy: 'total_signals', aliases: ['performance summary', 'signal performance', 'performance overview'] },
  { table: 'jarvas_chat_messages', label: 'JARVAS Conversation Archive', ownerScoped: true, orderBy: 'created_at', aliases: ['chat messages', 'conversation archive', 'jarvas messages', 'telegram messages'] },
  { table: 'jarvas_chat_memory', label: 'JARVAS Long-term Memory', ownerScoped: true, orderBy: 'updated_at', aliases: ['chat memory', 'conversation memory', 'jarvas memory'] },
  { table: 'voice_engine_settings', label: 'Voice Engine Settings', ownerScoped: false, orderBy: 'updated_at', aliases: ['voice settings', 'voice engine', 'tts settings'] },
];
function getJarvasDataset(tableInput: string): JarvasReadableDataset | null {
  const normalized = tableInput.trim().toLowerCase().replace(/^public\./, '').replace(/[\s-]+/g, '_');
  return JARVAS_READABLE_DATASETS.find((item) => item.table === normalized || item.aliases.some((alias) => alias.toLowerCase() === tableInput.trim().toLowerCase())) || null;
}
export function resolveJarvasDatabaseTable(query: string): string | null {
  const normalized = query.toLowerCase();
  const matches = JARVAS_READABLE_DATASETS.map((dataset) => ({
    dataset,
    score: [dataset.table, ...dataset.aliases].reduce((best, phrase) => normalized.includes(phrase.toLowerCase()) ? Math.max(best, phrase.length) : best, 0),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  return matches[0]?.dataset.table || null;
}
export async function getJarvasDatabaseOverview(): Promise<string> {
  const { db, ownerId } = getWorkspaceClient();
  const counts = await Promise.all(JARVAS_READABLE_DATASETS.map(async (dataset) => {
    let query = db.from(dataset.table).select('*', { count: 'exact', head: true });
    if (dataset.ownerScoped) query = query.eq('owner_id', ownerId);
    const { count, error } = await query;
    if (error) throw new Error('Unable to inspect ' + dataset.table + ': ' + error.message);
    return { ...dataset, count: count || 0 };
  }));
  return [
    'TRACEFX DATABASE CATALOG · READ-ONLY',
    'Accessible application datasets and current record counts:',
    ...counts.map((item) => '• ' + item.label + ' (' + item.table + '): ' + item.count + ' records'),
    '',
    'Use /db <table name> [page] to inspect records. Dataset pages contain up to 15 rows. Owner-scoped datasets are restricted to our configured workspace owner.',
  ].join('\n');
}
export async function getJarvasDatabaseRecords(tableInput: string, requestedPage = 1): Promise<string> {
  const dataset = getJarvasDataset(tableInput);
  if (!dataset) return 'Dataset not recognized. Use /db to list available tables and views, then /db <table name> [page].';
  const { db, ownerId } = getWorkspaceClient();
  const page = Math.max(1, Math.min(10000, Math.floor(requestedPage) || 1));
  const pageSize = 15;
  const from = (page - 1) * pageSize;
  let query = db.from(dataset.table).select('*', { count: 'exact' }).order(dataset.orderBy, { ascending: false }).range(from, from + pageSize - 1);
  if (dataset.ownerScoped) query = query.eq('owner_id', ownerId);
  const { data, count, error } = await query;
  if (error) throw new Error('Unable to read ' + dataset.table + ': ' + error.message);
  const total = count || 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const records = (data || []).map((row, index) => {
    const serialized = JSON.stringify(row);
    const safeRow = serialized.length > 2200 ? serialized.slice(0, 2200) + '… [row truncated for message size]' : serialized;
    return (from + index + 1) + '. ' + safeRow;
  });
  return [
    'DATABASE DATA · ' + dataset.label.toUpperCase(),
    'Table: public.' + dataset.table,
    'Records: ' + total + ' · Page ' + page + '/' + totalPages + ' · ' + pageSize + ' rows per page',
    dataset.ownerScoped ? 'Scope: configured workspace owner' : 'Scope: application-wide dataset/view',
    '',
    records.length ? records.join('\n') : 'No records found on this page.',
    '',
    page < totalPages ? 'More records are available. Request /db ' + dataset.table + ' ' + (page + 1) + ' for the next page.' : 'End of dataset.',
    'READ-ONLY: no database records were changed.',
  ].join('\n').slice(0, 14000);
}

export async function getJarvasHighImpactNews(limit = 8) {
  const calendar = await fetchNormalizedMacroCalendar();
  const now = Date.now();
  const upcoming = calendar.events
    .filter((event) =>
      event.currency === 'USD' &&
      event.impact === 'High' &&
      !event.isAllDayOrTentative &&
      event.timestampUtcMs > now
    )
    .sort((a, b) => a.timestampUtcMs - b.timestampUtcMs)
    .slice(0, Math.min(Math.max(limit, 1), 12))
    .map((event) => ({
      title: event.title,
      timestamp: event.timestampUtcMs,
      forecast: event.forecast || '—',
      previous: event.previous || '—',
      source: event.sourceAgency,
    }));

  return {
    upcoming,
    fetchedAt: calendar.engineMeta.fetchedAtIso,
    source: calendar.engineMeta.activeSource,
  };
}

export async function getJarvasPredictedNews(limit = 6) {
  const { db, ownerId } = getWorkspaceClient();
  const { data, error } = await db.from('news_predictions')
    .select('event_title,event_timestamp,version,status,generated_at,prediction_json')
    .eq('owner_id', ownerId)
    .order('generated_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 12));
  if (error) throw error;

  return ((data || []) as SavedNewsPredictionRow[]).map((row) => {
    const prediction = row.prediction_json || {};
    const reaction = prediction.marketReaction || {};
    const pairBiases = Array.isArray(reaction.pairBiases)
      ? reaction.pairBiases.slice(0, 5).map((item: any) => `${safeText(item.symbol, 24)}: ${safeText(item.bias, 24)}`)
      : [];
    return {
      title: row.event_title,
      timestamp: row.event_timestamp,
      status: row.status,
      version: row.version,
      generatedAt: row.generated_at,
      instrument: safeText(prediction.selectedInstrument, 24),
      signal: safeText(prediction.signal, 24) || 'Not specified',
      confidence: typeof prediction.confidencePercent === 'number' ? prediction.confidencePercent : null,
      reason: safeText(prediction.signalReason || prediction.outcome?.explanation, 260),
      pairBiases,
    };
  });
}

export function formatJarvasHighImpactNews(data: Awaited<ReturnType<typeof getJarvasHighImpactNews>>): string {
  const events = data.upcoming.length
    ? data.upcoming.map((event, index) => [
        `🗓️ ${index + 1}. ${event.title}`,
        `🕒 ${formatEatDate(event.timestamp)} EAT`,
        `📊 Forecast: ${event.forecast}  |  Previous: ${event.previous}`,
      ].join('\n')).join('\n\n')
    : 'No upcoming high-impact USD events were found in the calendar feed.';

  return [
    '🇺🇸  USD HIGH-IMPACT CALENDAR',
    '━━━━━━━━━━━━━━━━━━━━',
    events,
  ].join('\n');
}
export function formatJarvasPredictedNews(rows: Awaited<ReturnType<typeof getJarvasPredictedNews>>): string {
  if (!rows.length) return '🔮  SAVED NEWS PREDICTIONS\n━━━━━━━━━━━━━━━━━━━━\nNo saved news predictions were found.';
  const entries = rows.map((item, index) => [
    `🔮 ${index + 1}. ${item.title}`,
    `🗓️ Event: ${formatEatDate(item.timestamp)} EAT`,
    `🎯 ${item.instrument || 'Instrument not specified'} · ${item.signal}${item.confidence === null ? '' : ` · ${item.confidence}% confidence`}`,
    `📌 Status: ${item.status} · Version ${item.version}`,
    item.reason ? `💬 ${item.reason}` : '',
    item.pairBiases.length ? `📈 Pair bias: ${item.pairBiases.join(', ')}` : '',
    `💾 Saved: ${formatEatDate(item.generatedAt)} EAT`,
  ].filter(Boolean).join('\n')).join('\n\n');

  return ['🔮  SAVED NEWS PREDICTIONS', '━━━━━━━━━━━━━━━━━━━━', entries].join('\n');
}


type JarvasProviderStatus = { name: string; configured: boolean; models: string[] };
export function getJarvasModelStatus() {
  const providers: JarvasProviderStatus[] = [
    { name: 'XKIRO', configured: hasXkiroApiKey(), models: [XKIRO_QWEN_MAX_MODEL] },
    { name: 'OPENAI', configured: hasOpenAIApiKey(), models: [OPENAI_SOL_MODEL, OPENAI_ASTRA_MODEL] },
    { name: 'GEMINI', configured: hasGeminiApiKey(), models: [GEMINI_FALLBACK_MODEL] },
    { name: 'CLOUDFLARE', configured: hasCloudflareCredentials(), models: ['Gemma 4 26B A4B', 'Qwen 3.8 27B'] },
  ];
  return {
    providers,
    jarvas: { provider: 'XKIRO', model: XKIRO_QWEN_MAX_MODEL, configured: hasXkiroApiKey() },
  };
}

export function formatJarvasModelStatus(status: ReturnType<typeof getJarvasModelStatus>, latestSignal?: SignalRow) {
  const providerLines = status.providers.map((provider) =>
    `${provider.configured ? '🟢' : '⚪'} ${provider.name}: ${provider.configured ? 'Configured' : 'Not configured'}`
  );
  const latestModel = latestSignal?.model_route ? latestSignal.model_route : 'Not recorded';
  return [
    '🧠  TRACEFX MODEL INTELLIGENCE',
    '━━━━━━━━━━━━━━━━━━━━',
    '**PROVIDER AVAILABILITY**',
    ...providerLines,
    '',
    '**ACTIVE SELECTED MODEL**',
    'QWEN3.8 MAX',
    '',
    '**LATEST SAVED ANALYSIS**',
    `Most recent recorded model: ${latestModel}`,
    latestSignal ? `Signal: ${latestSignal.signal_type} ${latestSignal.pair} · ${latestSignal.timeframe} · ${dateLabel(latestSignal.created_at)} EAT` : 'No saved analysis is available.',
    '',
  ].join('\n');
}


export type JarvasChatRole = 'user' | 'assistant';
export type JarvasChatMessage = { id: number; role: JarvasChatRole; content: string; telegram_message_id: string | null };

export async function saveJarvasChatMessage(
  chatId: string,
  role: JarvasChatRole,
  content: string,
  telegramMessageId?: string,
): Promise<void> {
  const { db, ownerId } = getWorkspaceClient();
  const row = {
    owner_id: ownerId,
    chat_id: chatId,
    role,
    content: content.trim().slice(0, 12000),
    ...(telegramMessageId ? { telegram_message_id: telegramMessageId } : {}),
  };
  const { error } = await db.from('jarvas_chat_messages').insert(row);
  // Telegram may retry the same webhook update; the partial unique index makes user-message writes idempotent.
  if (error && error.code !== '23505') throw error;
}

export async function getJarvasConversationSummary(chatId: string): Promise<string> {
  const { db, ownerId } = getWorkspaceClient();
  const { data, error } = await db
    .from('jarvas_chat_memory')
    .select('summary')
    .eq('owner_id', ownerId)
    .eq('chat_id', chatId)
    .maybeSingle();
  if (error) throw error;
  return typeof data?.summary === 'string' ? data.summary : '';
}

export async function getJarvasMessagesForCompaction(chatId: string, limit = 20): Promise<JarvasChatMessage[]> {
  const { db, ownerId } = getWorkspaceClient();
  const { data, error } = await db
    .from('jarvas_chat_messages')
    .select('id,role,content,telegram_message_id')
    .eq('owner_id', ownerId)
    .eq('chat_id', chatId)
    .eq('summarized', false)
    .order('id', { ascending: true })
    .limit(Math.min(Math.max(limit, 1), 40));
  if (error) throw error;
  return (data || []) as JarvasChatMessage[];
}

export async function saveJarvasConversationSummary(
  chatId: string,
  summary: string,
  summarizedMessageIds: number[],
): Promise<void> {
  if (!summarizedMessageIds.length) return;
  const { db, ownerId } = getWorkspaceClient();
  const { error: memoryError } = await db.from('jarvas_chat_memory').upsert({
    owner_id: ownerId,
    chat_id: chatId,
    summary: summary.trim().slice(0, 10000),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'owner_id,chat_id' });
  if (memoryError) throw memoryError;
  const { error: messagesError } = await db
    .from('jarvas_chat_messages')
    .update({ summarized: true })
    .eq('owner_id', ownerId)
    .eq('chat_id', chatId)
    .in('id', summarizedMessageIds);
  if (messagesError) throw messagesError;
}

export async function getJarvasConversationContext(
  chatId: string,
  currentTelegramMessageId?: string,
  limit = 12,
): Promise<{ summary: string; messages: JarvasChatMessage[] }> {
  const { db, ownerId } = getWorkspaceClient();
  const [memoryResult, messagesResult] = await Promise.all([
    db.from('jarvas_chat_memory').select('summary').eq('owner_id', ownerId).eq('chat_id', chatId).maybeSingle(),
    db.from('jarvas_chat_messages')
      .select('id,role,content,telegram_message_id')
      .eq('owner_id', ownerId)
      .eq('chat_id', chatId)
      .eq('summarized', false)
      .order('id', { ascending: false })
      .limit(Math.min(Math.max(limit + 2, 2), 20)),
  ]);
  if (memoryResult.error) throw memoryResult.error;
  if (messagesResult.error) throw messagesResult.error;
  const messages = ((messagesResult.data || []) as JarvasChatMessage[])
    .filter((message) => !currentTelegramMessageId || message.telegram_message_id !== currentTelegramMessageId)
    .slice(0, limit)
    .reverse();
  return {
    summary: typeof memoryResult.data?.summary === 'string' ? memoryResult.data.summary : '',
    messages,
  };
}
