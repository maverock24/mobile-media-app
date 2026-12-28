import { describe, it, expect, beforeEach } from 'vitest';
import { offlinePathFor, type OfflineEntry } from '$lib/podcast/offlineIndex';
import {
	OFFLINE_DB_NAME,
	OFFLINE_STORE,
	loadOfflineEntries,
	saveOfflineEntry,
	removeOfflineEntry,
	removeOfflineEntries,
} from '$lib/podcast/offlineStore';

const makeEntry = (over: Partial<OfflineEntry> = {}): OfflineEntry => ({
	episodeId: '12:guid-1',
	podcastId: 1,
	audioUrl: 'https://example.com/audio-1.mp3',
	path: offlinePathFor(over.episodeId ?? '12:guid-1'),
	size: 1024,
	downloadedAt: 1_700_000_000_000,
	title: 'Episode 1',
	...over,
});

const clearOfflineDb = (): Promise<void> =>
	new Promise((res) => {
		const req = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
		req.onsuccess = () => res();
		req.onerror = () => res();
		req.onblocked = () => res();
	});

describe('offlineStore', () => {
	beforeEach(async () => {
		await clearOfflineDb();
	});

	it('loadOfflineEntries returns an empty list on a fresh database', async () => {
		expect(OFFLINE_STORE).toBe('episodes');
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});

	it('saveOfflineEntry then loadOfflineEntries returns the entry', async () => {
		const entry = makeEntry();

		await saveOfflineEntry(entry);

		await expect(loadOfflineEntries()).resolves.toEqual([entry]);
	});

	it('saveOfflineEntry replaces an entry with the same episodeId and leaves one row', async () => {
		await saveOfflineEntry(makeEntry());
		const updated = makeEntry({ title: 'Episode 1 (updated)', size: 2048 });

		await saveOfflineEntry(updated);

		const entries = await loadOfflineEntries();
		expect(entries).toHaveLength(1);
		expect(entries[0]).toEqual(updated);
	});

	it('removeOfflineEntry removes only the named id', async () => {
		const keep = makeEntry({ episodeId: '12:guid-1' });
		const drop = makeEntry({ episodeId: '12:guid-2' });
		await saveOfflineEntry(keep);
		await saveOfflineEntry(drop);

		await removeOfflineEntry(drop.episodeId);

		await expect(loadOfflineEntries()).resolves.toEqual([keep]);
	});

	it('removeOfflineEntries removes every listed id and leaves the others', async () => {
		const keep = makeEntry({ episodeId: '12:guid-3' });
		const dropA = makeEntry({ episodeId: '12:guid-1' });
		const dropB = makeEntry({ episodeId: '12:guid-2' });
		await saveOfflineEntry(keep);
		await saveOfflineEntry(dropA);
		await saveOfflineEntry(dropB);

		await removeOfflineEntries([dropA.episodeId, dropB.episodeId]);

		await expect(loadOfflineEntries()).resolves.toEqual([keep]);
	});
});
