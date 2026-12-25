import { fetchNormalizedMacroCalendar } from '@/lib/forex-factory-adapter';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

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
  order_fill: Record<string, unknown> | null;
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
  if (!row) return '🔎  SIGNAL NOT FOUND\\n\\nNo matching saved signal was found. Try /signal or /signal XAUUSD.';
  const levels = formatStructuredText(row.key_levels, 700);
  const rationale = formatStructuredText(row.technical_rationale, 1100);
  const confidence = row.signal_confidence === null ? '—' : `${row.signal_confidence}%`;
  const winProbability = row.ai_win_probability === null ? 'Not provided' : `${row.ai_win_probability}%`;
  const preferredTarget = row.preferred_take_profit ? `TP${row.preferred_take_profit}` : 'Not specified';
  const outcome = (row.outcome || 'UNRESOLVED').toUpperCase();

  const setup = [
    `💱 Pair: ${row.pair}   ·   ⏱️ Timeframe: ${row.timeframe}`,
    `🧭 Direction: ${row.signal_type}`,
    `⚙️ Execution: ${row.execution_category || row.order_type || 'Not specified'}`,
  ].join('\\n');

  const prices = [
    `📍 Market: ${safeText(row.current_market_price) || '—'}`,
    `🎯 Entry: ${safeText(row.entry_price) || '—'}`,
    `🛡️ Stop loss: ${safeText(row.stop_loss) || '—'}`,
    `🏁 TP1: ${safeText(row.take_profit_1) || '—'}`,
    `🏁 TP2: ${safeText(row.take_profit_2) || '—'}`,
    `🏁 TP3: ${safeText(row.take_profit_3) || '—'}`,
    `⚖️ Risk/reward: ${safeText(row.risk_reward_ratio) || '—'}`,
    `⭐ Preferred target: ${preferredTarget}`,
  ].join('\\n');

  const quality = [
    `📊 Signal confidence: ${confidence}`,
    `🧠 AI win probability: ${winProbability}`,
    `🤖 Model: ${safeText(row.model_route) || 'Not recorded'}`,
    `📌 Outcome: ${outcome}`,
  ].join('\\n');

  const analysis = [
    row.market_structure ? `🏗️ Market structure: ${safeText(row.market_structure, 280)}` : '',
    row.entry_trigger_note ? `🚦 Entry trigger: ${safeText(row.entry_trigger_note, 350)}` : '',
    row.invalidation_condition ? `⛔ Invalidation: ${safeText(row.invalidation_condition, 350)}` : '',
    row.preferred_take_profit_reason ? `🎯 Target rationale: ${safeText(row.preferred_take_profit_reason, 280)}` : '',
  ].filter(Boolean).join('\\n');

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
    analysis ? '' : '',
    analysis ? '**MARKET READ**' : '',
    analysis,
    levels ? '' : '',
    levels ? '**KEY LEVELS**' : '',
    levels,
    rationale ? '' : '',
    rationale ? '**ANALYSIS RATIONALE**' : '',
    rationale,
    '',
    `🕒 Saved: ${dateLabel(row.created_at)}`,
  ].filter((line, index, all) => line !== '' || (index > 0 && index < all.length - 1)).join('\\n');
}

export async function getJarvasRecentTrades(limit = 8): Promise<JournalRow[]> {
  const { db, ownerId } = getWorkspaceClient();
  const { data, error } = await db
    .from('trace_journal')
    .select('id,journal_number,pair,timeframe,signal_type,status,created_at,trade_result:payload->tradeResult,trade_execution:payload->tradeExecution,order_fill:payload->orderFill')
    .eq('owner_id', ownerId)
    .order('journal_number', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 20));
  if (error) throw error;
  return (data || []) as JournalRow[];
}

export async function getJarvasPerformance() {
  const { db, ownerId } = getWorkspaceClient();
  const [signalsResult, tradesResult] = await Promise.all([
    db.from('signal_history').select('signal_type,outcome').eq('owner_id', ownerId).limit(1000),
    db.from('trace_journal').select('status').eq('owner_id', ownerId).limit(1000),
  ]);
  if (signalsResult.error) throw signalsResult.error;
  if (tradesResult.error) throw tradesResult.error;

  const signals = signalsResult.data || [];
  const trades = tradesResult.data || [];
  const wins = signals.filter((row) => row.signal_type !== 'HOLD' && row.outcome === 'WON').length;
  const losses = signals.filter((row) => row.signal_type !== 'HOLD' && row.outcome === 'LOST').length;
  const decided = wins + losses;
  const open = trades.filter((row) => row.status === 'OPEN').length;
  const pending = trades.filter((row) => row.status === 'PENDING').length;
  const journalWins = trades.filter((row) => row.status === 'WON').length;
  const journalLosses = trades.filter((row) => row.status === 'LOST').length;

  return {
    savedSignals: signals.length,
    buySignals: signals.filter((row) => row.signal_type === 'BUY').length,
    sellSignals: signals.filter((row) => row.signal_type === 'SELL').length,
    holdSignals: signals.filter((row) => row.signal_type === 'HOLD').length,
    wins,
    losses,
    decided,
    winRate: decided ? Math.round((wins / decided) * 100) : null,
    journalTrades: trades.length,
    openTrades: open,
    pendingOrders: pending,
    journalWins,
    journalLosses,
  };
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
  const rate = stats.winRate === null ? 'Not enough resolved outcomes' : `${stats.winRate}%`;
  return [
    'TRACEFX PERFORMANCE SNAPSHOT',
    `Saved signals: ${stats.savedSignals} (BUY ${stats.buySignals} · SELL ${stats.sellSignals} · HOLD ${stats.holdSignals})`,
    `Resolved signal outcomes: ${stats.wins} WON · ${stats.losses} LOST`,
    `Win rate: ${rate}`,
    `Journal: ${stats.journalTrades} trades · ${stats.openTrades} open · ${stats.pendingOrders} pending`,
    `Journal results: ${stats.journalWins} WON · ${stats.journalLosses} LOST`,
    '',
    'Win rate is calculated only from saved BUY/SELL signals with a recorded WON or LOST outcome. It is historical, not a prediction.',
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
