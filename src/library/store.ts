/**
 * The song library in IndexedDB: one record per song ("songs") and one WAV file per track ("blobs",
 * keyed "<song id>/<track>"). A song's record is written last, so a save that was cut short leaves
 * only loose files, which `purgeExpired` sweeps away.
 */
import {
  LIBRARY_MAX_BYTES,
  LIBRARY_MAX_SONGS,
  expiredIds,
  isExpired,
  pickEvictions,
  sanitizeRecord,
  songIdOfKey,
  trackKey,
  trackKeyRange,
  type SavedLyrics,
  type SongRecord,
} from '../lib/library';

const DB_NAME = 'bk-library';
const SONGS = 'songs';
const BLOBS = 'blobs';

let opened: Promise<IDBDatabase> | null = null;

/** False where the browser has no IndexedDB at all. */
export function libraryAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function open(): Promise<IDBDatabase> {
  if (!libraryAvailable()) return Promise.reject(new Error('This browser cannot keep songs.'));
  if (!opened) {
    opened = new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(SONGS, { keyPath: 'id' });
        r.result.createObjectStore(BLOBS);
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => {
          db.close();
          opened = null;
        };
        resolve(db);
      };
      r.onerror = () => reject(r.error ?? new Error('The song library could not be opened.'));
      r.onblocked = () => reject(new Error('The song library is blocked by another tab.'));
    });
    opened.catch(() => {
      opened = null;
    });
  }
  return opened;
}

/** Run `work` in one transaction; resolves with whatever `work` hands to `out` once the transaction has committed. */
async function transact<T = void>(stores: string | string[], mode: IDBTransactionMode, work: (tx: IDBTransaction, out: (v: T) => void) => void): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let value: T;
    work(tx, (v) => (value = v));
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error ?? new Error('The song library failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('The song library failed.'));
  });
}

/** Every valid song, newest first. Unusable records are deleted. */
export async function listSongs(): Promise<SongRecord[]> {
  const raw = await transact<unknown[]>(SONGS, 'readonly', (tx, out) => {
    const r = tx.objectStore(SONGS).getAll();
    r.onsuccess = () => out(r.result as unknown[]);
  });
  const good: SongRecord[] = [];
  const bad: string[] = [];
  for (const item of raw) {
    const rec = sanitizeRecord(item);
    if (rec) good.push(rec);
    else if (typeof (item as { id?: unknown })?.id === 'string') bad.push((item as { id: string }).id);
  }
  if (bad.length) await deleteSongs(bad).catch(() => undefined);
  return good.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getRecord(id: string): Promise<SongRecord | null> {
  const raw = await transact<unknown>(SONGS, 'readonly', (tx, out) => {
    const r = tx.objectStore(SONGS).get(id);
    r.onsuccess = () => out(r.result);
  });
  return sanitizeRecord(raw);
}

export async function putRecord(rec: SongRecord): Promise<void> {
  await transact(SONGS, 'readwrite', (tx) => {
    tx.objectStore(SONGS).put(rec);
  });
}

export async function getTrack(id: string, track: string): Promise<Blob | null> {
  const blob = await transact<unknown>(BLOBS, 'readonly', (tx, out) => {
    const r = tx.objectStore(BLOBS).get(trackKey(id, track));
    r.onsuccess = () => out(r.result);
  });
  return blob instanceof Blob ? blob : null;
}

async function putTrack(id: string, track: string, blob: Blob): Promise<void> {
  await transact(BLOBS, 'readwrite', (tx) => {
    tx.objectStore(BLOBS).put(blob, trackKey(id, track));
  });
}

export async function deleteSongs(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await transact([SONGS, BLOBS], 'readwrite', (tx) => {
    for (const id of ids) {
      tx.objectStore(SONGS).delete(id);
      tx.objectStore(BLOBS).delete(IDBKeyRange.bound(...trackKeyRange(id)));
    }
  });
}

export const deleteSong = (id: string): Promise<void> => deleteSongs([id]);

/** Replace a song's lyrics. Does nothing when the song is gone (so a late save cannot bring it back). */
export async function patchLyrics(id: string, lyrics: SavedLyrics): Promise<void> {
  await transact(SONGS, 'readwrite', (tx) => {
    const store = tx.objectStore(SONGS);
    const r = store.get(id);
    r.onsuccess = () => {
      if (r.result) store.put({ ...(r.result as object), lyrics });
    };
  });
}

/** Track files whose song record does not exist (a save that was cut short). */
async function orphanIds(): Promise<string[]> {
  return transact<string[]>([SONGS, BLOBS], 'readonly', (tx, out) => {
    const songs = tx.objectStore(SONGS).getAllKeys();
    const blobs = tx.objectStore(BLOBS).getAllKeys();
    blobs.onsuccess = () => {
      const have = new Set((songs.result as IDBValidKey[]).map(String));
      out([...new Set((blobs.result as IDBValidKey[]).map((k) => songIdOfKey(String(k))))].filter((id) => !have.has(id)));
    };
  });
}

/** Delete the songs that are past their day. Returns their ids. */
export async function purgeExpired(now = Date.now()): Promise<string[]> {
  const gone = expiredIds(await listSongs(), now);
  await deleteSongs(gone);
  return gone;
}

/**
 * Delete loose track files left by a save that was cut short. Call it once when the page opens,
 * before this page saves anything (a save in progress also looks like loose files until its record is written).
 */
export async function sweepOrphans(): Promise<void> {
  await deleteSongs(await orphanIds());
}

/** How much more this site may store, or Infinity when the browser will not say. */
async function freeBytes(): Promise<number> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.quota !== undefined && e.usage !== undefined) return Math.max(0, e.quota - e.usage);
  } catch {
    /* unknown */
  }
  return Infinity;
}

/** Delete what has to go so `incoming` bytes fit. False means they cannot fit even then. */
export async function makeRoom(incoming: number, now = Date.now()): Promise<boolean> {
  const recs = await listSongs();
  const plan = pickEvictions(recs, incoming, { maxSongs: LIBRARY_MAX_SONGS, maxBytes: LIBRARY_MAX_BYTES, freeBytes: await freeBytes() }, now);
  await deleteSongs(plan.evict);
  return plan.fits;
}

export interface SongPart {
  name: string;
  /** Builds the file when its turn comes, so only one track is in memory at a time. */
  make(): Blob | Promise<Blob>;
}

const nextTurn = () => new Promise<void>((r) => setTimeout(r, 0));

/** Store the tracks one by one, then the record. A failure removes whatever was stored. */
export async function saveSong(rec: SongRecord, parts: readonly SongPart[]): Promise<void> {
  try {
    for (const p of parts) {
      await putTrack(rec.id, p.name, await p.make());
      await nextTurn(); // let the page breathe between the big files
    }
    await putRecord(rec);
  } catch (err) {
    await deleteSong(rec.id).catch(() => undefined);
    throw err;
  }
}

/** A record that is still there and still within its day, else null. */
export async function getLiveRecord(id: string, now = Date.now()): Promise<SongRecord | null> {
  const rec = await getRecord(id);
  return rec && !isExpired(rec, now) ? rec : null;
}
