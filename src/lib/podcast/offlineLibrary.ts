/**
 * Offline podcast factory (QRSPI `podcast-offline`, slice S3).
 *
 * One factory owns every Filesystem and offline-index write: hydrate the index
 * on startup, download an episode into durable `Directory.Data` with the
 * plugin's progress event, remove one entry, remove every entry of a podcast,
 * and answer the player's synchronous resolver from cached playable URLs.
 *
 * Seam: a plain `.ts` factory with no runes, built exactly like
 * `createPodcastLibrary` (podcastLibrary.ts). The view owns the reactive
 * `index` and `downloading` state and passes it through accessors, so the
 * markup stays reactive while the factory holds only the playable-URL cache.
 */
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { addToast } from '$lib/stores/toastStore.svelte';
import type { PersistedEpisode } from '$lib/stores/settings.svelte';
import {
	entriesForPodcast,
	findOfflineEntry,
	offlinePathFor,
	type OfflineEntry,
	type OfflineIndex,
} from '$lib/podcast/offlineIndex';
import {
	loadOfflineEntries,
	removeOfflineEntries,
	saveOfflineEntry,
} from '$lib/podcast/offlineStore';

/** The view-owned state this factory reads and writes. */
export interface PodcastOfflineView {
	/** Every stored offline entry, keyed by `episodeId`. */
	index: OfflineIndex;
	/** episodeId -> true while a download for that episode is running. */
	downloading: Record<string, boolean>;
}

export interface PodcastOfflineOptions {
	/** The view-owned state the factory reads and writes. */
	view: PodcastOfflineView;
}

/** Per-view offline episode storage, removal and playback resolution. */
export interface PodcastOffline {
	/** Load the index and cache a playable URL per entry, self-healing a missing file. */
	hydrate(): Promise<void>;
	/** Download one episode into `Directory.Data` and commit its index entry. */
	download(
		podcastId: number,
		episode: Pick<PersistedEpisode, 'id' | 'title' | 'audioUrl'>,
	): Promise<void>;
	/** Remove the stored copy of the matched entry (file, URL and index entry). */
	remove(episode: Pick<PersistedEpisode, 'id' | 'audioUrl'>): Promise<void>;
	/** Remove every stored episode of one podcast; returns the count removed. */
	removeAllForPodcast(podcastId: number): Promise<number>;
	/** Synchronous resolver: the stored copy when playable, else the remote URL. */
	resolve(episode: Pick<PersistedEpisode, 'id' | 'audioUrl'>): { url: string; local: boolean };
}

const STORE_ERROR = 'Could not store this episode offline.';
const NO_AUDIO_ERROR = 'This episode has no downloadable audio.';
const REMOVE_ERROR = 'Could not remove the offline copy.';

export function createPodcastOffline(opts: PodcastOfflineOptions): PodcastOffline {
	const { view } = opts;

	/**
	 * Playable URL per entry's `episodeId` (native: `convertFileSrc(uri)`,
	 * web: an object URL). Private to the factory: `resolve` is synchronous and
	 * reads only `view.index` plus this map (R5).
	 */
	const playable = new Map<string, string>();

	/** Resolve one stored entry to a URL the audio element can play. */
	async function resolvePlayableUrl(entry: OfflineEntry): Promise<string> {
		if (Capacitor.isNativePlatform()) {
			const { uri } = await Filesystem.getUri({ path: entry.path, directory: Directory.Data });
			return Capacitor.convertFileSrc(uri);
		}
		const { data } = await Filesystem.readFile({ path: entry.path, directory: Directory.Data });
		if (!(data instanceof Blob)) throw new Error('Stored audio is not a blob');
		return URL.createObjectURL(data);
	}

	/** Drop the cached playable URL for one entry, revoking a web object URL. */
	function releasePlayable(episodeId: string): void {
		const url = playable.get(episodeId);
		if (!url) return;
		if (!Capacitor.isNativePlatform()) URL.revokeObjectURL(url);
		playable.delete(episodeId);
	}

	/** The in-flight hydrate run, or null when no hydrate is running. */
	let hydrateDone: Promise<void> | null = null;

	/**
	 * Wait for an in-flight hydrate to settle before a mutation reads or writes
	 * `view.index` or the store, so the late `view.index = kept` commit can
	 * never drop a new entry or resurrect a removed one. Loops in case another
	 * hydrate starts while waiting. Never blocks when no hydrate is running.
	 */
	async function awaitHydrate(): Promise<void> {
		while (hydrateDone) await hydrateDone.catch(() => {});
	}

	function hydrate(): Promise<void> {
		const run = runHydrate();
		hydrateDone = run;
		const clear = () => {
			if (hydrateDone === run) hydrateDone = null;
		};
		void run.then(clear, clear);
		return run;
	}

	async function runHydrate(): Promise<void> {
		let entries: OfflineEntry[];
		try {
			entries = await loadOfflineEntries();
		} catch {
			// A failed index read means there is nothing to show; no toast (D10).
			view.index = {};
			return;
		}
		const kept: OfflineIndex = {};
		for (const entry of entries) {
			try {
				playable.set(entry.episodeId, await resolvePlayableUrl(entry));
				kept[entry.episodeId] = entry;
			} catch {
				// Self-heal: the stored file is missing or unreadable, drop the entry.
				void removeOfflineEntries([entry.episodeId]).catch(() => {});
			}
		}
		view.index = kept;
	}

	async function download(
		podcastId: number,
		episode: Pick<PersistedEpisode, 'id' | 'title' | 'audioUrl'>,
	): Promise<void> {
		await awaitHydrate();
		// Double-tap guard.
		if (view.downloading[episode.id]) return;
		// D2: the button is a toggle; an offline row removes, it never re-downloads.
		if (findOfflineEntry(view.index, episode)) return;
		if (!episode.audioUrl) {
			addToast({ message: NO_AUDIO_ERROR, type: 'error', autoDismissMs: 4000 });
			return;
		}
		view.downloading = { ...view.downloading, [episode.id]: true };

		const path = offlinePathFor(episode.id);
		let listener: PluginListenerHandle | undefined;
		let lastBytes = 0;
		let objectUrl: string | null = null;
		try {
			// R2: the progress event supplies the byte count, not a percentage.
			listener = await Filesystem.addListener('progress', (status) => {
				if (status.url === episode.audioUrl) lastBytes = status.bytes;
			});
			// D7: durable app-private storage, never Directory.Cache. The returned
			// `path` is ignored (R1): playback reads by relative path + directory.
			await Filesystem.downloadFile({
				url: episode.audioUrl,
				path,
				directory: Directory.Data,
				progress: true,
			});
			const entry: OfflineEntry = {
				episodeId: episode.id,
				podcastId,
				audioUrl: episode.audioUrl,
				path,
				size: lastBytes,
				downloadedAt: Date.now(),
				title: episode.title,
			};
			const url = await resolvePlayableUrl(entry);
			if (!Capacitor.isNativePlatform()) objectUrl = url;
			// The commit point: nothing before it changes `view.index`.
			await saveOfflineEntry(entry);
			playable.set(entry.episodeId, url);
			view.index = { ...view.index, [entry.episodeId]: entry };
		} catch {
			// D10: leave no partial file and no index entry, then toast.
			await Filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => {});
			if (objectUrl) URL.revokeObjectURL(objectUrl);
			addToast({ message: STORE_ERROR, type: 'error', autoDismissMs: 4000 });
		} finally {
			await listener?.remove().catch(() => {});
			const next = { ...view.downloading };
			delete next[episode.id];
			view.downloading = next;
		}
	}

	async function remove(episode: Pick<PersistedEpisode, 'id' | 'audioUrl'>): Promise<void> {
		await awaitHydrate();
		const entry = findOfflineEntry(view.index, episode);
		if (!entry) return;
		// Delete the found entry's own file, not one derived from the row's id (R4).
		await Filesystem.deleteFile({ path: entry.path, directory: Directory.Data }).catch(() => {});
		try {
			// Keyed by the entry's own episodeId: the row's id may have drifted (R4).
			await removeOfflineEntries([entry.episodeId]);
		} catch {
			// Leave `view.index` and `playable` untouched; hydrate self-heals the file.
			addToast({ message: REMOVE_ERROR, type: 'error', autoDismissMs: 4000 });
			return;
		}
		releasePlayable(entry.episodeId);
		const next = { ...view.index };
		delete next[entry.episodeId];
		view.index = next;
	}

	async function removeAllForPodcast(podcastId: number): Promise<number> {
		await awaitHydrate();
		const entries = entriesForPodcast(view.index, podcastId);
		if (entries.length === 0) return 0;
		for (const entry of entries) {
			await Filesystem.deleteFile({ path: entry.path, directory: Directory.Data }).catch(() => {});
		}
		try {
			await removeOfflineEntries(entries.map((e) => e.episodeId));
		} catch {
			addToast({ message: REMOVE_ERROR, type: 'error', autoDismissMs: 4000 });
			return 0;
		}
		const next = { ...view.index };
		for (const entry of entries) {
			releasePlayable(entry.episodeId);
			delete next[entry.episodeId];
		}
		view.index = next;
		return entries.length;
	}

	function resolve(
		episode: Pick<PersistedEpisode, 'id' | 'audioUrl'>,
	): { url: string; local: boolean } {
		const entry = findOfflineEntry(view.index, episode);
		if (!entry) return { url: episode.audioUrl, local: false };
		const url = playable.get(entry.episodeId);
		if (!url) return { url: episode.audioUrl, local: false };
		return { url, local: true };
	}

	return { hydrate, download, remove, removeAllForPodcast, resolve };
}
