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

export async function getJarvasHighImpactNews(limit = 8) {
  const { db, ownerId } = getWorkspaceClient();
  const [calendar, predictionsResult] = await Promise.all([
    fetchNormalizedMacroCalendar(),
    db.from('news_predictions')
      .select('event_title,event_timestamp,version,status,generated_at,prediction_json')
      .eq('owner_id', ownerId)
      .order('generated_at', { ascending: false })
      .limit(30),
  ]);
  if (predictionsResult.error) throw predictionsResult.error;

  const now = Date.now();
  const upcoming = calendar.events
    .filter((event) => event.impact === 'High' && !event.isAllDayOrTentative && event.timestampUtcMs > now)
    .slice(0, Math.min(Math.max(limit, 1), 12))
    .map((event) => ({
      title: event.title,
      currency: event.currency,
      timestamp: event.timestampUtcMs,
      forecast: event.forecast || 'Unavailable',
      previous: event.previous || 'Unavailable',
      pairs: event.affectedPairs.slice(0, 6).map((pair) => pair.symbol),
      overview: event.officialOverview,
      usualEffect: event.usualEffect,
      source: event.sourceAgency,
    }));

  const savedPredictions = ((predictionsResult.data || []) as SavedNewsPredictionRow[])
    .slice(0, 6)
    .map((row) => {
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

  return {
    upcoming,
    savedPredictions,
    fetchedAt: calendar.engineMeta.fetchedAtIso,
    source: calendar.engineMeta.activeSource,
  };
}

export function formatJarvasHighImpactNews(data: Awaited<ReturnType<typeof getJarvasHighImpactNews>>): string {
  const dateLabel = (value: number | string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('en-GB', {
      timeZone: 'Africa/Kampala',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  };

  const upcomingText = data.upcoming.length
    ? data.upcoming.map((event, index) => [
        `${index + 1}. ${event.currency} — ${event.title}`,
        `When: ${dateLabel(event.timestamp)} EAT`,
        `Forecast: ${event.forecast} · Previous: ${event.previous}`,
        `Affected instruments: ${event.pairs.join(', ') || 'Not listed'}`,
        event.usualEffect ? `Typical effect: ${event.usualEffect}` : '',
      ].filter(Boolean).join('\\n')).join('\\n\\n')
    : 'No upcoming high-impact events were returned by the calendar feed.';

  const predictionsText = data.savedPredictions.length
    ? data.savedPredictions.map((item, index) => [
        `${index + 1}. ${item.title}`,
        `Event: ${dateLabel(item.timestamp)} · Version ${item.version} · ${item.status}`,
        `Instrument: ${item.instrument || 'Not specified'} · Signal: ${item.signal}${item.confidence === null ? '' : ` · Confidence: ${item.confidence}%`}`,
        item.reason,
        item.pairBiases.length ? `Pair bias: ${item.pairBiases.join(', ')}` : '',
      ].filter(Boolean).join('\\n')).join('\\n\\n')
    : 'No saved news predictions were found.';

  return [
    'HIGH-IMPACT NEWS BRIEF',
    'UPCOMING EVENTS (Uganda / EAT)',
    upcomingText,
    '',
    'SAVED NEWS PREDICTIONS',
    predictionsText,
    '',
    `Calendar source: ${data.source}`,
    `Last refreshed: ${dateLabel(data.fetchedAt)} EAT`,
    'Calendar schedules and forecasts can change. This is context, not a trade instruction.',
  ].join('\\n');
}
