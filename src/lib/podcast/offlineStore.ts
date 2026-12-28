/**
 * IndexedDB persistence for offline podcast episodes (QRSPI `podcast-offline`,
 * slice S2).
 *
 * The offline index lives in its own database so the 120-episode
 * localStorage trim (settings.svelte.ts) cannot drop it (D6). Every function
 * opens its own connection and closes it in `finally`; every function throws
 * on failure, the toast decision belongs to the offline factory (D10).
 */

import { idbDelete, idbPut } from '$lib/utils/idb';
import type { OfflineEntry } from '$lib/podcast/offlineIndex';

export const OFFLINE_DB_NAME = 'music-app-podcast-offline';
export const OFFLINE_STORE = 'episodes';

/** Open the offline database, creating the `episodes` store on first use. */
export function openOfflineDb(): Promise<IDBDatabase> {
	return new Promise((res, rej) => {
		const req = indexedDB.open(OFFLINE_DB_NAME, 1);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(OFFLINE_STORE)) db.createObjectStore(OFFLINE_STORE);
		};
		req.onsuccess = () => res(req.result);
		req.onerror = () => rej(req.error);
		// Reject instead of hanging when another connection blocks the version change.
		req.onblocked = () => rej(new Error('IDB open blocked'));
	});
}

/** Every offline entry stored, read in a single read transaction. */
export async function loadOfflineEntries(): Promise<OfflineEntry[]> {
	const db = await openOfflineDb();
	try {
		return await new Promise<OfflineEntry[]>((res, rej) => {
			const req = db.transaction(OFFLINE_STORE).objectStore(OFFLINE_STORE).getAll();
			req.onsuccess = () => res(req.result as OfflineEntry[]);
			req.onerror = () => rej(req.error);
		});
	} finally {
		db.close();
	}
}

/** Insert or replace one entry, keyed out-of-line by `entry.episodeId`. */
export async function saveOfflineEntry(entry: OfflineEntry): Promise<void> {
	const db = await openOfflineDb();
	try {
		await idbPut(db, OFFLINE_STORE, entry, entry.episodeId);
	} finally {
		db.close();
	}
}

/** Remove one entry by its episode id. */
export async function removeOfflineEntry(episodeId: string): Promise<void> {
	const db = await openOfflineDb();
	try {
		await idbDelete(db, OFFLINE_STORE, episodeId);
	} finally {
		db.close();
	}
}

/** Remove several entries on one connection (the set is small, per podcast). */
export async function removeOfflineEntries(episodeIds: readonly string[]): Promise<void> {
	const db = await openOfflineDb();
	try {
		for (const episodeId of episodeIds) {
			await idbDelete(db, OFFLINE_STORE, episodeId);
		}
	} finally {
		db.close();
	}
}
