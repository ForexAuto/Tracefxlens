import {
  AnalysisMode,
  DEFAULT_TOP_DOWN_PAIR_ID,
  resolveTopDownTimeframePair,
  SignalType,
  TradingSignalResponse,
} from './trading-data';
import {
  deriveExecutionCategory,
  normalizeOrderType,
} from './signal-sanitizer';

const DB_NAME = 'tracefx_lens_persistence';
const DB_VERSION = 4;
const STORE_NAME = 'workspace_state';
export const HISTORY_STORE_NAME = 'signal_history';
export const TRACE_JOURNAL_STORE_NAME = 'trace_journal';
export const TRACE_JOURNAL_TOMBSTONE_STORE_NAME = 'trace_journal_deleted';
const RECORD_KEY = 'active_analyze_session';
const SINGLE_WORKSPACE_KEY = 'analyze_workspace_single_v1';
const CRT_WORKSPACE_KEY = 'analyze_workspace_crt_v1';
const workspaceRecordKey = (mode: AnalysisMode) => mode === 'top_down_crt' ? CRT_WORKSPACE_KEY : SINGLE_WORKSPACE_KEY;
const PREFS_LOCAL_KEY = 'tracefx_lens_prefs_v1';

export interface PersistedWorkspaceState {
  selectedPair: string;
  selectedTimeframe: string;
  analysisMode?: AnalysisMode;
  topDownPairId?: string;
  imageDataUrl: string | null;
  macroImageDataUrl?: string | null;
  signal: TradingSignalResponse | null;
  rejectedFinding?: string | null;
  wasAnalyzing?: boolean;
  updatedAt: number;
}

interface LightweightPrefs {
  selectedPair: string;
  selectedTimeframe: string;
  analysisMode?: AnalysisMode;
  topDownPairId?: string;
}

export function openAppDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(HISTORY_STORE_NAME)) {
        db.createObjectStore(HISTORY_STORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(TRACE_JOURNAL_STORE_NAME)) {
        db.createObjectStore(TRACE_JOURNAL_STORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(TRACE_JOURNAL_TOMBSTONE_STORE_NAME)) {
        db.createObjectStore(TRACE_JOURNAL_TOMBSTONE_STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return openAppDatabase();
}

type VoiceBriefingWorkspace = 'analyze' | 'live_chart';

const VOICE_BRIEFING_KEYS: Record<VoiceBriefingWorkspace, string> = {
  analyze: 'active_tracefx_analyze_voice_briefing_v1',
  live_chart: 'active_tracefx_live_chart_voice_briefing_v1',
};
const VOICE_BRIEFING_FALLBACK_KEYS: Record<VoiceBriefingWorkspace, string> = {
  analyze: 'tracefx_analyze_voice_briefing_v1',
  live_chart: 'tracefx_live_chart_voice_briefing_v1',
};

// The former shared briefing belongs to Smart Chart Analysis. It is never
// exposed to Live Chart Terminal, preventing cross-workspace audio restores.
const LEGACY_VOICE_BRIEFING_KEY = 'active_tracefx_voice_briefing_v1';
const LEGACY_VOICE_BRIEFING_FALLBACK_KEY = 'tracefx_voice_briefing_v1';

export interface PersistedVoiceBriefing {
  status: 'pending' | 'ready';
  narration: string;
  audio?: string;
  mimeType?: string;
  updatedAt: number;
}

export async function saveVoiceBriefing(
  briefing: Omit<PersistedVoiceBriefing, 'updatedAt'>,
  workspace: VoiceBriefingWorkspace = 'analyze',
): Promise<void> {
  const payload: PersistedVoiceBriefing = { ...briefing, updatedAt: Date.now() };
  const key = VOICE_BRIEFING_KEYS[workspace];
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload, key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Voice briefing write failed')); };
    });
  } catch {
    try {
      window.localStorage.setItem(VOICE_BRIEFING_FALLBACK_KEYS[workspace], JSON.stringify(payload));
    } catch {
      // IndexedDB is the primary durable store; ignore unavailable fallback storage.
    }
  }
}

export async function loadVoiceBriefing(
  workspace: VoiceBriefingWorkspace = 'analyze',
): Promise<PersistedVoiceBriefing | null> {
  const key = VOICE_BRIEFING_KEYS[workspace];
  try {
    const db = await openDatabase();
    const record = await new Promise<PersistedVoiceBriefing | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).get(key);
      request.onsuccess = () => { db.close(); resolve((request.result as PersistedVoiceBriefing) || null); };
      request.onerror = () => { db.close(); reject(request.error || new Error('Voice briefing read failed')); };
    });
    if (record) return record;
  } catch {
    // Try the workspace-specific localStorage fallback below.
  }

  try {
    const raw = window.localStorage.getItem(VOICE_BRIEFING_FALLBACK_KEYS[workspace]);
    if (raw) return JSON.parse(raw) as PersistedVoiceBriefing;
  } catch {
    // Continue to the one-time Analyze migration below.
  }

  if (workspace === 'analyze') {
    try {
      const db = await openDatabase();
      const legacy = await new Promise<PersistedVoiceBriefing | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const request = tx.objectStore(STORE_NAME).get(LEGACY_VOICE_BRIEFING_KEY);
        request.onsuccess = () => { db.close(); resolve((request.result as PersistedVoiceBriefing) || null); };
        request.onerror = () => { db.close(); reject(request.error || new Error('Legacy voice briefing read failed')); };
      });
      if (legacy) {
        await saveVoiceBriefing(legacy, 'analyze');
        return legacy;
      }
    } catch {
      // Try migrating the old localStorage copy.
    }
    try {
      const raw = window.localStorage.getItem(LEGACY_VOICE_BRIEFING_FALLBACK_KEY);
      if (raw) {
        const legacy = JSON.parse(raw) as PersistedVoiceBriefing;
        await saveVoiceBriefing(legacy, 'analyze');
        return legacy;
      }
    } catch {
      // No legacy briefing is available.
    }
  }
  return null;
}

export async function clearVoiceBriefing(
  workspace: VoiceBriefingWorkspace = 'analyze',
): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(VOICE_BRIEFING_KEYS[workspace]);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Voice briefing clear failed')); };
    });
  } catch {
    // Continue to clear the workspace-specific fallback storage.
  }
  try {
    window.localStorage.removeItem(VOICE_BRIEFING_FALLBACK_KEYS[workspace]);
  } catch {
    // Ignore storage restrictions.
  }
}

export function saveLightweightPrefs(prefs: LightweightPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFS_LOCAL_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

export function loadLightweightPrefs(): LightweightPrefs | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PREFS_LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LightweightPrefs>;
    if (parsed.selectedPair && parsed.selectedTimeframe) {
      return {
        selectedPair: String(parsed.selectedPair),
        selectedTimeframe: String(parsed.selectedTimeframe),
        analysisMode:
          parsed.analysisMode === 'top_down_crt' ? 'top_down_crt' : 'single',
        topDownPairId: resolveTopDownTimeframePair(parsed.topDownPairId).id,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveWorkspaceState(
  state: Omit<PersistedWorkspaceState, 'updatedAt'>
): Promise<void> {
  const normalizedPairId = resolveTopDownTimeframePair(
    state.topDownPairId || DEFAULT_TOP_DOWN_PAIR_ID
  ).id;

  saveLightweightPrefs({
    selectedPair: state.selectedPair,
    selectedTimeframe: state.selectedTimeframe,
    analysisMode: state.analysisMode || 'single',
    topDownPairId: normalizedPairId,
  });

  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const payload: PersistedWorkspaceState = {
        ...state,
        updatedAt: Date.now(),
      };
      store.put(payload, workspaceRecordKey(state.analysisMode || 'single'));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('IndexedDB write failed'));
      };
    });
  } catch {
    // Fallback for restricted WebViews where IndexedDB is blocked
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(
          workspaceRecordKey(state.analysisMode || 'single'),
          JSON.stringify({ ...state, updatedAt: Date.now() })
        );
      } catch {
        // Ignore if image exceeds localStorage quota
      }
    }
  }
}

function sanitizePersistedSignal(
  rawSignal: TradingSignalResponse | null | undefined
): TradingSignalResponse | null {
  if (!rawSignal) return null;
  const upper = String(rawSignal.signalType || 'HOLD').toUpperCase();
  let signalType: SignalType = 'HOLD';
  if (upper.startsWith('BUY')) signalType = 'BUY';
  else if (upper.startsWith('SELL')) signalType = 'SELL';

  const orderType = normalizeOrderType(
    rawSignal.orderType ?? rawSignal.executionCategory,
    signalType,
    rawSignal.signalType
  );

  return {
    ...rawSignal,
    signalType,
    orderType,
    executionCategory: deriveExecutionCategory(signalType, orderType),
  };
}

export async function loadWorkspaceState(mode?: AnalysisMode): Promise<PersistedWorkspaceState | null> {
  const fallbackPrefs = loadLightweightPrefs();
  const requestedMode = mode || fallbackPrefs?.analysisMode || 'single';
  const requestedKey = workspaceRecordKey(requestedMode);

  try {
    const db = await openDatabase();
    const record = await new Promise<PersistedWorkspaceState | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(requestedKey);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as PersistedWorkspaceState) || null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error || new Error('IndexedDB read failed'));
      };
    });

    if (record) {
      return {
        selectedPair: record.selectedPair || fallbackPrefs?.selectedPair || 'XAU/USD',
        selectedTimeframe: record.selectedTimeframe || fallbackPrefs?.selectedTimeframe || 'H1',
        analysisMode:
          record.analysisMode === 'top_down_crt'
            ? 'top_down_crt'
            : fallbackPrefs?.analysisMode || 'single',
        topDownPairId: resolveTopDownTimeframePair(
          record.topDownPairId || fallbackPrefs?.topDownPairId || DEFAULT_TOP_DOWN_PAIR_ID
        ).id,
        imageDataUrl: record.imageDataUrl ?? null,
        macroImageDataUrl: record.macroImageDataUrl ?? null,
        signal: sanitizePersistedSignal(record.signal),
        rejectedFinding: record.rejectedFinding ?? null,
        wasAnalyzing: Boolean(record.wasAnalyzing),
        updatedAt: record.updatedAt || Date.now(),
      };
    }
  } catch {
    // Fallback read from localStorage if IndexedDB is unavailable
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(requestedKey);
        if (raw) {
          const parsed = JSON.parse(raw) as PersistedWorkspaceState;
          return {
            ...parsed,
            analysisMode:
              parsed.analysisMode === 'top_down_crt' ? 'top_down_crt' : 'single',
            topDownPairId: resolveTopDownTimeframePair(
              parsed.topDownPairId || fallbackPrefs?.topDownPairId || DEFAULT_TOP_DOWN_PAIR_ID
            ).id,
            macroImageDataUrl: parsed.macroImageDataUrl ?? null,
            signal: sanitizePersistedSignal(parsed.signal),
          };
        }
      } catch {
        // Ignore parse error
      }
    }
  }

  // Migrate the previous shared record only into the mode it originally represented.
  try {
    const db = await openDatabase();
    const legacy = await new Promise<PersistedWorkspaceState | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => { db.close(); resolve((req.result as PersistedWorkspaceState) || null); };
      req.onerror = () => { db.close(); reject(req.error || new Error('Legacy workspace read failed')); };
    });
    if (legacy && (legacy.analysisMode || 'single') === requestedMode) {
      return { ...legacy, analysisMode: requestedMode, macroImageDataUrl: legacy.macroImageDataUrl ?? null, signal: sanitizePersistedSignal(legacy.signal) };
    }
  } catch { /* Legacy record is optional after migration. */ }

  if (fallbackPrefs && requestedMode === (fallbackPrefs.analysisMode || 'single')) {
    return {
      selectedPair: fallbackPrefs.selectedPair,
      selectedTimeframe: fallbackPrefs.selectedTimeframe,
      analysisMode: fallbackPrefs.analysisMode || 'single',
      topDownPairId: resolveTopDownTimeframePair(
        fallbackPrefs.topDownPairId || DEFAULT_TOP_DOWN_PAIR_ID
      ).id,
      imageDataUrl: null,
      macroImageDataUrl: null,
      signal: null,
      wasAnalyzing: false,
      updatedAt: Date.now(),
    };
  }

  return null;
}


export interface PersistedLiveChartBars {
  pair: string;
  timeframe: string;
  bars: Array<{ timestamp: number; open: number; high: number; low: number; close: number; volume: number }>;
  updatedAt: number;
}
const LIVE_CHART_CACHE_PREFIX = 'live_chart_ohlc_cache_v2';
const LEGACY_LIVE_CHART_CACHE_KEY = 'live_chart_ohlc_cache_v1';
function liveChartBarsKey(pair: string, timeframe: string) {
  return `${LIVE_CHART_CACHE_PREFIX}:${pair}:${timeframe}`;
}
export async function saveLiveChartBars(pair: string, timeframe: string, bars: PersistedLiveChartBars['bars']): Promise<void> {
  if (typeof window === 'undefined' || !pair || !timeframe || !bars.length) return;
  const payload: PersistedLiveChartBars = { pair, timeframe, bars: bars.slice(-500), updatedAt: Date.now() };
  const key = liveChartBarsKey(pair, timeframe);
  try { window.localStorage.setItem(key, JSON.stringify(payload)); } catch { /* IndexedDB remains primary. */ }
  try {
    const db = await openAppDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload, key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Live chart cache write failed')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Live chart cache write aborted')); };
    });
  } catch { /* The localStorage mirror keeps the latest candle cache available. */ }
}
export async function loadLiveChartBars(pair: string, timeframe: string): Promise<PersistedLiveChartBars | null> {
  if (typeof window === 'undefined' || !pair || !timeframe) return null;
  const key = liveChartBarsKey(pair, timeframe);
  let indexed: PersistedLiveChartBars | null = null;
  try {
    const db = await openAppDatabase();
    indexed = await new Promise<PersistedLiveChartBars | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => { db.close(); resolve((req.result as PersistedLiveChartBars) || null); };
      req.onerror = () => { db.close(); reject(req.error || new Error('Live chart cache read failed')); };
    });
  } catch { /* Read the local mirror below. */ }
  let local: PersistedLiveChartBars | null = null;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) local = JSON.parse(raw) as PersistedLiveChartBars;
  } catch { /* Ignore malformed fallback data. */ }
  const matches = (record: PersistedLiveChartBars | null): record is PersistedLiveChartBars =>
    Boolean(record && record.pair === pair && record.timeframe === timeframe && Array.isArray(record.bars));
  const current = [indexed, local].filter(matches).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (current) return current;

  // One-time migration from the previous single-pair cache key.
  let legacy: PersistedLiveChartBars | null = null;
  try {
    const db = await openAppDatabase();
    legacy = await new Promise<PersistedLiveChartBars | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(LEGACY_LIVE_CHART_CACHE_KEY);
      req.onsuccess = () => { db.close(); resolve((req.result as PersistedLiveChartBars) || null); };
      req.onerror = () => { db.close(); reject(req.error || new Error('Legacy chart cache read failed')); };
    });
  } catch { /* Try the legacy localStorage mirror. */ }
  if (!matches(legacy)) {
    try {
      const raw = window.localStorage.getItem(LEGACY_LIVE_CHART_CACHE_KEY);
      legacy = raw ? JSON.parse(raw) as PersistedLiveChartBars : null;
    } catch { legacy = null; }
  }
  if (matches(legacy)) {
    await saveLiveChartBars(pair, timeframe, legacy.bars);
    return legacy;
  }
  return null;
}

export interface PersistedLiveChartSignal {
  pair: string;
  timeframe: string;
  strategyMode?: 'ms' | 'snd';
  signal: TradingSignalResponse;
  generatedAt: string;
  modelRoute: TradingSignalResponse['modelRoute'];
  updatedAt: number;
}
const LIVE_CHART_SIGNAL_PREFIX = 'live_chart_signal_v1';
function liveChartSignalKey(pair: string, timeframe: string, strategyMode: 'ms' | 'snd' = 'ms') {
  return strategyMode === 'snd'
    ? `${LIVE_CHART_SIGNAL_PREFIX}:${pair}:${timeframe}:snd`
    : `${LIVE_CHART_SIGNAL_PREFIX}:${pair}:${timeframe}`;
}
export async function saveLiveChartSignal(
  pair: string,
  timeframe: string,
  signal: TradingSignalResponse,
  generatedAt: string,
  strategyMode: 'ms' | 'snd' = 'ms'
): Promise<void> {
  if (typeof window === 'undefined' || !pair || !timeframe || !signal) return;
  const payload: PersistedLiveChartSignal = {
    pair, timeframe, strategyMode, signal, generatedAt,
    modelRoute: signal.modelRoute,
    updatedAt: Date.now(),
  };
  const key = liveChartSignalKey(pair, timeframe, strategyMode);
  try { window.localStorage.setItem(key, JSON.stringify(payload)); } catch { /* IndexedDB remains primary. */ }
  try {
    const db = await openAppDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload, key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Live chart signal write failed')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Live chart signal write aborted')); };
    });
  } catch { /* The localStorage mirror preserves the generated result if IndexedDB is unavailable. */ }
}
export async function clearLiveChartSignal(
  pair: string,
  timeframe: string,
  strategyMode: 'ms' | 'snd' = 'ms'
): Promise<void> {
  if (typeof window === 'undefined' || !pair || !timeframe) return;
  const key = liveChartSignalKey(pair, timeframe, strategyMode);
  try { window.localStorage.removeItem(key); } catch { /* Continue with IndexedDB cleanup. */ }
  try {
    const db = await openAppDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Live chart signal clear failed')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Live chart signal clear aborted')); };
    });
  } catch { /* localStorage copy has already been removed. */ }
}
export async function loadLiveChartSignal(
  pair: string,
  timeframe: string,
  strategyMode: 'ms' | 'snd' = 'ms'
): Promise<PersistedLiveChartSignal | null> {
  if (typeof window === 'undefined' || !pair || !timeframe) return null;
  const key = liveChartSignalKey(pair, timeframe, strategyMode);
  let indexed: PersistedLiveChartSignal | null = null;
  try {
    const db = await openAppDatabase();
    indexed = await new Promise<PersistedLiveChartSignal | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => { db.close(); resolve((req.result as PersistedLiveChartSignal) || null); };
      req.onerror = () => { db.close(); reject(req.error || new Error('Live chart signal read failed')); };
    });
  } catch { /* Read localStorage mirror below. */ }
  let local: PersistedLiveChartSignal | null = null;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) local = JSON.parse(raw) as PersistedLiveChartSignal;
  } catch { /* Ignore unavailable or malformed fallback data. */ }
  const candidates = [indexed, local].filter((item): item is PersistedLiveChartSignal =>
    Boolean(item && item.pair === pair && item.timeframe === timeframe && item.signal && Number.isFinite(item.updatedAt))
  );
  return candidates.sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
}
