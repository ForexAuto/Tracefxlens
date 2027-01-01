import { openAppDatabase, TRACE_JOURNAL_STORE_NAME, TRACE_JOURNAL_TOMBSTONE_STORE_NAME } from './workspace-storage';

export interface TraceJournalRecord {
  id: string; publicId?: string; journalNumber?: number; sourceSignalId: string; pair: string; signalType: 'BUY' | 'SELL';
  timeframe: string; modelRoute: 'GS' | 'GA' | 'GH' | 'GM' | 'HY' | 'NV1' | 'NV2' | 'QW' | 'QM' | 'UNRECORDED' | null; payload: Record<string, any>;
  status: 'PENDING' | 'OPEN' | 'WON' | 'LOST' | 'CLOSED' | 'CANCELLED' | 'EXPIRED'; createdAt: string;
}
const LOCAL_KEY = 'tracefx_lens_trace_journal_cache_v1';
const CACHE_UPDATED_KEY = 'tracefx_lens_trace_journal_cache_updated_v2';
const TOMBSTONES_KEY = 'tracefx_lens_trace_journal_deleted_v1';
const SERWIST_CACHE_NAME = 'tracefx-journal-api-v1';
const CACHE_MAX_AGE_MS = 5 * 60_000;

function getJournalOrder(record: TraceJournalRecord): number {
  if (Number.isFinite(record.journalNumber)) return Number(record.journalNumber);
  const match = /^tracefxlens-signal([1-9]\d*)$/.exec(record.publicId || '');
  return match ? Number(match[1]) : 0;
}
function sortNewestLogged(records: TraceJournalRecord[]): TraceJournalRecord[] {
  return [...records].sort((a, b) => getJournalOrder(b) - getJournalOrder(a));
}

export function isJournalCacheFresh(): boolean {
  if (typeof window === 'undefined') return false;
  try { const savedAt = Number(window.localStorage.getItem(CACHE_UPDATED_KEY) || 0); return savedAt > 0 && Date.now() - savedAt < CACHE_MAX_AGE_MS; } catch { return false; }
}
function readLocal(): TraceJournalRecord[] {
  if (typeof window === 'undefined') return [];
  try { const raw = window.localStorage.getItem(LOCAL_KEY); const parsed = raw ? JSON.parse(raw) : []; return Array.isArray(parsed) ? parsed.map((record) => ({ ...record, modelRoute: record?.modelRoute === 'PR' ? 'GS' : String(record?.modelRoute) === 'FB' ? 'GH' : record?.modelRoute, payload: record?.payload?.modelRoute === 'FB' ? { ...record.payload, modelRoute: 'GH' } : record?.payload })) : []; } catch { return []; }
}
function readLocalTombstones(): string[] {
  if (typeof window === 'undefined') return [];
  try { const raw = window.localStorage.getItem(TOMBSTONES_KEY); const parsed = raw ? JSON.parse(raw) : []; return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; }
}
async function getTombstoneIds(): Promise<Set<string>> {
  const ids = new Set(readLocalTombstones());
  try {
    const db = await openAppDatabase();
    const stored = await new Promise<Array<{id:string}>>((resolve, reject) => {
      const tx = db.transaction(TRACE_JOURNAL_TOMBSTONE_STORE_NAME, 'readonly');
      const request = tx.objectStore(TRACE_JOURNAL_TOMBSTONE_STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result as Array<{id:string}>) || []);
      request.onerror = () => reject(request.error || new Error('Journal deletion markers could not be read'));
      tx.oncomplete = () => db.close();
    });
    stored.forEach((item) => ids.add(item.id));
  } catch { /* localStorage remains the fallback. */ }
  return ids;
}
function writeLocal(records: TraceJournalRecord[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(records.map((record) => ({ ...record, payload: { ...record.payload, chartImageUrl: null } }))));
    window.localStorage.setItem(CACHE_UPDATED_KEY, String(Date.now()));
  } catch { /* IndexedDB remains primary. */ }
}
export async function loadCachedJournalRecords(): Promise<TraceJournalRecord[]> {
  const deleted = await getTombstoneIds();
  let records: TraceJournalRecord[] = [];
  try {
    const db = await openAppDatabase();
    records = await new Promise<TraceJournalRecord[]>((resolve, reject) => {
      const tx = db.transaction(TRACE_JOURNAL_STORE_NAME, 'readonly');
      const request = tx.objectStore(TRACE_JOURNAL_STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result as TraceJournalRecord[]) || []);
      request.onerror = () => reject(request.error || new Error('Journal cache read failed'));
      tx.oncomplete = () => db.close();
    });
  } catch { /* Use localStorage fallback. */ }
  if (!records.length) records = readLocal();
  return records.map((record) => ({ ...record, modelRoute: (record.modelRoute as string) === 'PR' ? 'GS' : String(record.modelRoute) === 'FB' ? 'GH' : record.modelRoute, payload: record.payload?.modelRoute === 'PR' ? { ...record.payload, modelRoute: 'GS' } : record.payload?.modelRoute === 'FB' ? { ...record.payload, modelRoute: 'GH' } : record.payload })).filter((record) => !deleted.has(record.id)).sort((a,b) => getJournalOrder(b) - getJournalOrder(a));
}
export async function loadCachedJournalRecord(id: string): Promise<TraceJournalRecord | null> {
  if ((await getTombstoneIds()).has(id)) return null;
  return (await loadCachedJournalRecords()).find((record) => record.id === id || record.publicId === id) || null;
}
export async function saveCachedJournalRecords(records: TraceJournalRecord[]): Promise<void> {
  const deleted = await getTombstoneIds();
  const sorted = sortNewestLogged(records.filter((record) => !deleted.has(record.id)));
  writeLocal(sorted);
  try {
    const db = await openAppDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(TRACE_JOURNAL_STORE_NAME, 'readwrite');
      const store = tx.objectStore(TRACE_JOURNAL_STORE_NAME);
      store.clear(); for (const record of sorted) store.put(record);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Journal cache write failed')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Journal cache write aborted')); };
    });
  } catch { /* localStorage fallback already updated. */ }
}
export async function upsertCachedJournalRecord(record: TraceJournalRecord): Promise<void> {
  if ((await getTombstoneIds()).has(record.id)) return;
  const records = await loadCachedJournalRecords();
  await saveCachedJournalRecords([record, ...records.filter((item) => item.id !== record.id)]);
}
export async function deleteCachedJournalRecord(id: string): Promise<void> {
  // Persist the tombstone before touching caches so an in-flight stale GET cannot resurrect this row.
  const ids = new Set(readLocalTombstones()); ids.add(id);
  try { window.localStorage.setItem(TOMBSTONES_KEY, JSON.stringify([...ids])); } catch { /* IndexedDB marker below is the durable fallback. */ }
  try {
    const db = await openAppDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([TRACE_JOURNAL_TOMBSTONE_STORE_NAME, TRACE_JOURNAL_STORE_NAME], 'readwrite');
      tx.objectStore(TRACE_JOURNAL_TOMBSTONE_STORE_NAME).put({ id, deletedAt: Date.now() });
      tx.objectStore(TRACE_JOURNAL_STORE_NAME).delete(id);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Journal cache deletion failed')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Journal cache deletion aborted')); };
    });
  } catch { /* localStorage tombstone still prevents stale cache resurrection. */ }
  const remaining = await loadCachedJournalRecords();
  writeLocal(remaining);
  // Serwist caches the collection GET response separately from IndexedDB/localStorage.
  if (typeof window !== 'undefined' && 'caches' in window) {
    try { await window.caches.delete(SERWIST_CACHE_NAME); } catch { /* A later network request will refresh it. */ }
  }
}
