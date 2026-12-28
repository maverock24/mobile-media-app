/**
 * Pure offline-index seam for podcast episodes (QRSPI `podcast-offline`, slice S1).
 *
 * Every identity, path and row-state question about an offline episode is
 * answerable here with no IO, no Capacitor import and no runes, so the offline
 * store (S2) and the offline factory (S3) have nothing left to guess.
 */

/** One episode stored offline. Keyed by `episodeId` in the offline index. */
export interface OfflineEntry {
	/** Key in the store; `buildEpisodeId` (rss.ts) as it was when downloaded. */
	episodeId: string;
	/** `PersistedPodcast.id`. */
	podcastId: number;
	/** The source enclosure URL at download time. */
	audioUrl: string;
	/** Relative name under `Directory.Data`, = `offlinePathFor(episodeId)`. */
	path: string;
	/** Bytes from the last progress event, 0 when unknown. */
	size: number;
	/** `Date.now()` when the download settled. */
	downloadedAt: number;
	/** Episode title at download time. */
	title: string;
}

/** The offline index, keyed by `episodeId`. */
export type OfflineIndex = Record<string, OfflineEntry>;

/** The state the episode row's offline button reflects. */
export type OfflineRowState = 'remote' | 'downloading' | 'offline';

/**
 * 8 lowercase hex chars of 32-bit FNV-1a over the string's UTF-16 code units.
 * Module-private: only `offlinePathFor` should ever mint a file name.
 */
function fnv1a32Hex(value: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * The deterministic flat file name for an episode's offline audio.
 *
 * `buildEpisodeId` embeds an itunesId, a guid, an enclosure URL or
 * `episode-${index}`, so a raw id can hold `:`, `/`, `?` and `&`; hashing it
 * keeps the name safe inside the flat `Directory.Data` layout.
 */
export function offlinePathFor(episodeId: string): string {
	return `podcast-offline-${fnv1a32Hex(episodeId)}.audio`;
}

/**
 * Find the offline entry for an episode: by id first, else by a non-empty
 * `audioUrl` match (the episode id changes across a feed refresh). Copies the
 * match order of `mergeEpisodeHistory` (progress.ts).
 */
export function findOfflineEntry(
	index: OfflineIndex,
	episode: { id: string; audioUrl: string },
): OfflineEntry | undefined {
	const direct = index[episode.id];
	if (direct) return direct;
	for (const entry of Object.values(index)) {
		if (entry.audioUrl && entry.audioUrl === episode.audioUrl) return entry;
	}
	return undefined;
}

/**
 * The row's offline button state. The downloading check comes first so an
 * in-flight re-download of an entry that still exists shows the spinner.
 */
export function offlineRowState(
	index: OfflineIndex,
	downloading: Record<string, boolean>,
	episode: { id: string; audioUrl: string },
): OfflineRowState {
	if (downloading[episode.id]) return 'downloading';
	if (findOfflineEntry(index, episode)) return 'offline';
	return 'remote';
}

/** Every offline entry stored for one podcast. */
export function entriesForPodcast(index: OfflineIndex, podcastId: number): OfflineEntry[] {
	return Object.values(index).filter((entry) => entry.podcastId === podcastId);
}

/** True when a podcast has at least one episode stored offline. */
export function hasOfflineForPodcast(index: OfflineIndex, podcastId: number): boolean {
	return entriesForPodcast(index, podcastId).length > 0;
}
