import { LedgerEntry } from '../types/ledger';

const DB_NAME = 'ammit-whisper-ledger-db';
const DB_VERSION = 1;
const STORE_NAME = 'entries';
const FALLBACK_KEY = 'ammit_ledger_entries_v1';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

function loadFallback(): LedgerEntry[] {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveFallback(entries: LedgerEntry[]): void {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(entries));
  } catch {
    // ignore storage quota errors
  }
}

export async function loadAllEntries(): Promise<LedgerEntry[]> {
  try {
    const db = await openDb();
    return await new Promise<LedgerEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as LedgerEntry[]) ?? [];
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return loadFallback();
  }
}

export async function persistEntry(entry: LedgerEntry): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const existing = loadFallback();
    saveFallback([entry, ...existing.filter((e) => e.id !== entry.id)]);
  }
}

export async function removeEntry(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    saveFallback(loadFallback().filter((e) => e.id !== id));
  }
}

export async function clearAllEntries(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    saveFallback([]);
  }
}

export function exportEntriesToCsv(entries: LedgerEntry[]): string {
  const header = 'Time,Customer,Type,Amount,CashTendered,Change,Confidence,Language,Transcript';
  const rows = entries.map((e) => {
    const safeTranscript = `"${e.rawTranscript.replace(/"/g, '""')}"`;
    const safeCustomer = `"${e.customer.replace(/"/g, '""')}"`;
    return [
      e.createdAt,
      safeCustomer,
      e.action,
      e.amount,
      e.cashTendered ?? '',
      e.change,
      Math.round(e.confidence * 100) + '%',
      e.language,
      safeTranscript,
    ].join(',');
  });
  return [header, ...rows].join('\n');
}
