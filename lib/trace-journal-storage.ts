import { openAppDatabase, TRACE_JOURNAL_STORE_NAME } from './workspace-storage';

export interface TraceJournalRecord {
  id: string; sourceSignalId: string; pair: string; signalType: 'BUY' | 'SELL';
  timeframe: string; modelRoute: 'PR' | 'FB' | null; payload: Record<string, any>;
  status: 'OPEN' | 'WON' | 'LOST' | 'CLOSED'; createdAt: string;
}
const LOCAL_KEY = 'tracefx_lens_trace_journal_cache_v1';
const CACHE_UPDATED_KEY = 'tracefx_lens_trace_journal_cache_updated_v1';
const CACHE_MAX_AGE_MS = 5 * 60_000;
export function isJournalCacheFresh(): boolean {
  if (typeof window === 'undefined') return false;
  try { const savedAt = Number(window.localStorage.getItem(CACHE_UPDATED_KEY) || 0); return savedAt > 0 && Date.now() - savedAt < CACHE_MAX_AGE_MS; } catch { return false; }
}
function readLocal(): TraceJournalRecord[] {
  if (typeof window === 'undefined') return [];
  try { const raw = window.localStorage.getItem(LOCAL_KEY); const parsed = raw ? JSON.parse(raw) : []; return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}
function writeLocal(records: TraceJournalRecord[]) {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(LOCAL_KEY, JSON.stringify(records.map((record) => ({ ...record, payload: { ...record.payload, chartImageUrl: null } })))); window.localStorage.setItem(CACHE_UPDATED_KEY, String(Date.now())); } catch { /* IndexedDB remains primary. */ }
}
export async function loadCachedJournalRecords(): Promise<TraceJournalRecord[]> {
  try {
    const db = await openAppDatabase();
    const records = await new Promise<TraceJournalRecord[]>((resolve, reject) => {
      const tx = db.transaction(TRACE_JOURNAL_STORE_NAME, 'readonly'); const request = tx.objectStore(TRACE_JOURNAL_STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result as TraceJournalRecord[]) || []);
      request.onerror = () => reject(request.error || new Error('Journal cache read failed'));
      tx.oncomplete = () => db.close();
    });
    if (records.length) return records.sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  } catch { /* Use localStorage fallback. */ }
  return readLocal().sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
export async function loadCachedJournalRecord(id: string): Promise<TraceJournalRecord | null> {
  return (await loadCachedJournalRecords()).find((record) => record.id === id) || null;
}
export async function saveCachedJournalRecords(records: TraceJournalRecord[]): Promise<void> {
  const sorted = [...records].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)); writeLocal(sorted);
  try {
    const db = await openAppDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(TRACE_JOURNAL_STORE_NAME, 'readwrite'); const store = tx.objectStore(TRACE_JOURNAL_STORE_NAME);
      store.clear(); for (const record of sorted) store.put(record);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Journal cache write failed')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Journal cache write aborted')); };
    });
  } catch { /* localStorage fallback already updated. */ }
}
export async function upsertCachedJournalRecord(record: TraceJournalRecord): Promise<void> {
  const records = await loadCachedJournalRecords(); await saveCachedJournalRecords([record, ...records.filter((item) => item.id !== record.id)]);
}
export async function deleteCachedJournalRecord(id: string): Promise<void> {
  const records = await loadCachedJournalRecords(); await saveCachedJournalRecords(records.filter((record) => record.id !== id));
}
