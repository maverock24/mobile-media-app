import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The factory reaches the device only through Capacitor and the Filesystem
// plugin, and reports failures only through the toast store. Both are replaced
// with stand-ins so `isNativePlatform` can be flipped per test and every
// Filesystem call can be asserted. The offline index store is real (backed by
// fake-indexeddb from tests/unit/setup.ts), wrapped only so `saveOfflineEntry`
// can be made to reject for the quota case. `offlineIndex` is real.
const mocks = vi.hoisted(() => ({
	native: { value: false },
	convertFileSrc: vi.fn((p: string) => `https://localhost/_capacitor_file_${p}`),
	addToast: vi.fn(),
	downloadFile: vi.fn(),
	getUri: vi.fn(),
	readFile: vi.fn(),
	deleteFile: vi.fn(),
	addListener: vi.fn(),
	listenerRemove: vi.fn(),
	progress: { cb: null as ((status: { url: string; bytes: number; contentLength: number }) => void) | null },
}));

vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: () => mocks.native.value,
		convertFileSrc: mocks.convertFileSrc,
	},
}));

vi.mock('@capacitor/filesystem', () => ({
	Directory: { Data: 'DATA', Cache: 'CACHE' },
	Filesystem: {
		downloadFile: mocks.downloadFile,
		getUri: mocks.getUri,
		readFile: mocks.readFile,
		deleteFile: mocks.deleteFile,
		addListener: mocks.addListener,
	},
}));

vi.mock('$lib/stores/toastStore.svelte', () => ({
	addToast: mocks.addToast,
}));

vi.mock('$lib/podcast/offlineStore', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/podcast/offlineStore')>();
	return { ...actual, saveOfflineEntry: vi.fn(actual.saveOfflineEntry) };
});

import { Directory } from '@capacitor/filesystem';
import {
	createPodcastOffline,
	type PodcastOffline,
	type PodcastOfflineView,
} from '$lib/podcast/offlineLibrary';
import { offlinePathFor, type OfflineEntry } from '$lib/podcast/offlineIndex';
import {
	OFFLINE_DB_NAME,
	loadOfflineEntries,
	saveOfflineEntry,
} from '$lib/podcast/offlineStore';
import type { PersistedEpisode } from '$lib/stores/settings.svelte';

// ── helpers ──────────────────────────────────────────────────

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

/** Let the microtask queue drain (the factory awaits the Filesystem plugin). */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const clearOfflineDb = (): Promise<void> =>
	new Promise((res) => {
		const req = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
		req.onsuccess = () => res();
		req.onerror = () => res();
		req.onblocked = () => res();
	});

const makeEpisode = (over: Partial<PersistedEpisode> = {}): PersistedEpisode => ({
	id: '1379461519:guid-1',
	title: 'Episode 1',
	description: '',
	duration: 120,
	publishedAt: '2026-01-01T00:00:00Z',
	played: false,
	progress: 0,
	positionSec: 0,
	audioUrl: 'https://example.com/audio-1.mp3',
	...over,
});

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

let objectUrlSeq = 0;
const createObjectURL = vi.fn((_blob: Blob | MediaSource) => `blob:mock-${++objectUrlSeq}`);
const revokeObjectURL = vi.fn((_url: string) => {});
let originalCreate: typeof URL.createObjectURL;
let originalRevoke: typeof URL.revokeObjectURL;

let view: PodcastOfflineView;
let offline: PodcastOffline;

beforeEach(async () => {
	await clearOfflineDb();
	originalCreate = URL.createObjectURL;
	originalRevoke = URL.revokeObjectURL;
	URL.createObjectURL = createObjectURL;
	URL.revokeObjectURL = revokeObjectURL;
	createObjectURL.mockClear();
	revokeObjectURL.mockClear();
	objectUrlSeq = 0;

	mocks.native.value = false;
	mocks.progress.cb = null;
	mocks.convertFileSrc.mockClear();
	mocks.addToast.mockReset();
	mocks.downloadFile.mockReset().mockResolvedValue({ path: 'ignored-returned-path' });
	mocks.getUri.mockReset().mockResolvedValue({ uri: 'file:///data/podcast-offline-x.audio' });
	mocks.readFile.mockReset().mockResolvedValue({ data: new Blob(['audio']) });
	mocks.deleteFile.mockReset().mockResolvedValue(undefined);
	mocks.listenerRemove.mockReset().mockResolvedValue(undefined);
	mocks.addListener.mockReset().mockImplementation(
		async (_eventName: string, cb: (status: { url: string; bytes: number; contentLength: number }) => void) => {
			mocks.progress.cb = cb;
			return { remove: mocks.listenerRemove };
		},
	);
	vi.mocked(saveOfflineEntry).mockClear();

	view = { index: {}, downloading: {} };
	offline = createPodcastOffline({ view });
});

afterEach(() => {
	URL.createObjectURL = originalCreate;
	URL.revokeObjectURL = originalRevoke;
});

describe('offlineLibrary', () => {
	it('download stores the episode under Directory.Data at the deterministic path and adds an index entry', async () => {
		const episode = makeEpisode();
		mocks.downloadFile.mockImplementation(async () => {
			mocks.progress.cb?.({ url: episode.audioUrl, bytes: 4096, contentLength: 4096 });
			return { path: 'ignored-returned-path' };
		});

		await offline.download(7, episode);

		expect(Directory.Data).toBe('DATA');
		expect(mocks.downloadFile).toHaveBeenCalledWith({
			url: episode.audioUrl,
			path: offlinePathFor(episode.id),
			directory: Directory.Data,
			progress: true,
		});
		expect(view.index[episode.id]).toEqual({
			episodeId: episode.id,
			podcastId: 7,
			audioUrl: episode.audioUrl,
			path: offlinePathFor(episode.id),
			size: 4096,
			downloadedAt: expect.any(Number) as number,
			title: episode.title,
		});
		expect(mocks.listenerRemove).toHaveBeenCalled();
		await expect(loadOfflineEntries()).resolves.toEqual([view.index[episode.id]]);
	});

	it('download on native resolves the playable URL through Filesystem.getUri and Capacitor.convertFileSrc', async () => {
		mocks.native.value = true;
		const episode = makeEpisode();
		const uri = 'file:///data/user/0/app/files/podcast-offline-x.audio';
		mocks.getUri.mockResolvedValue({ uri });

		await offline.download(7, episode);

		expect(mocks.getUri).toHaveBeenCalledWith({
			path: offlinePathFor(episode.id),
			directory: Directory.Data,
		});
		expect(mocks.convertFileSrc).toHaveBeenCalledWith(uri);
		expect(offline.resolve(episode)).toEqual({
			url: `https://localhost/_capacitor_file_${uri}`,
			local: true,
		});
		expect(mocks.readFile).not.toHaveBeenCalled();
	});

	it('download on web creates an object URL from the stored blob and marks the row offline', async () => {
		const episode = makeEpisode();
		const blob = new Blob(['audio-bytes']);
		mocks.readFile.mockResolvedValue({ data: blob });

		await offline.download(7, episode);

		expect(mocks.readFile).toHaveBeenCalledWith({
			path: offlinePathFor(episode.id),
			directory: Directory.Data,
		});
		expect(createObjectURL).toHaveBeenCalledWith(blob);
		expect(view.index[episode.id]).toBeDefined();
		expect(offline.resolve(episode)).toEqual({ url: 'blob:mock-1', local: true });
	});

	it('download keeps the episode in the downloading set while in flight and clears it afterwards', async () => {
		const episode = makeEpisode();
		const pending = deferred<{ path: string }>();
		mocks.downloadFile.mockReturnValue(pending.promise);

		const running = offline.download(7, episode);
		await flush();
		expect(view.downloading[episode.id]).toBe(true);

		pending.resolve({ path: 'ignored-returned-path' });
		await running;

		expect(view.downloading[episode.id]).toBeUndefined();
		expect(view.index[episode.id]).toBeDefined();
		expect(mocks.listenerRemove).toHaveBeenCalled();
	});

	it('download ignores a second call for the same episode while one is in flight', async () => {
		const episode = makeEpisode();
		const pending = deferred<{ path: string }>();
		mocks.downloadFile.mockReturnValue(pending.promise);

		const first = offline.download(7, episode);
		await flush();
		await offline.download(7, episode);

		expect(mocks.downloadFile).toHaveBeenCalledTimes(1);
		expect(mocks.addListener).toHaveBeenCalledTimes(1);

		pending.resolve({ path: 'ignored-returned-path' });
		await first;
		expect(view.downloading[episode.id]).toBeUndefined();
	});

	it('download does not re-download an episode that already has an offline entry', async () => {
		const episode = makeEpisode();
		await offline.download(7, episode);
		const stored = view.index[episode.id];
		mocks.downloadFile.mockClear();
		mocks.addListener.mockClear();

		await offline.download(7, episode);

		expect(mocks.downloadFile).not.toHaveBeenCalled();
		expect(mocks.addListener).not.toHaveBeenCalled();
		expect(mocks.addToast).not.toHaveBeenCalled();
		expect(view.index[episode.id]).toEqual(stored);
	});

	it('download toasts and stores nothing when the episode has no audioUrl', async () => {
		const episode = makeEpisode({ audioUrl: '' });

		await offline.download(7, episode);

		expect(mocks.addToast).toHaveBeenCalledWith({
			message: 'This episode has no downloadable audio.',
			type: 'error',
			autoDismissMs: 4000,
		});
		expect(mocks.downloadFile).not.toHaveBeenCalled();
		expect(view.index).toEqual({});
		expect(view.downloading[episode.id]).toBeUndefined();
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});

	it('a failed downloadFile deletes the partial file, leaves no index entry and toasts an error', async () => {
		const episode = makeEpisode();
		mocks.downloadFile.mockRejectedValue(new Error('network down'));

		await offline.download(7, episode);

		expect(mocks.deleteFile).toHaveBeenCalledWith({
			path: offlinePathFor(episode.id),
			directory: Directory.Data,
		});
		expect(view.index).toEqual({});
		expect(view.downloading[episode.id]).toBeUndefined();
		expect(mocks.addToast).toHaveBeenCalledWith({
			message: 'Could not store this episode offline.',
			type: 'error',
			autoDismissMs: 4000,
		});
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});

	it('a failed index write deletes the stored file, leaves no index entry and toasts an error', async () => {
		const episode = makeEpisode();
		vi.mocked(saveOfflineEntry).mockRejectedValueOnce(
			new DOMException('quota', 'QuotaExceededError'),
		);

		await offline.download(7, episode);

		expect(mocks.deleteFile).toHaveBeenCalledWith({
			path: offlinePathFor(episode.id),
			directory: Directory.Data,
		});
		expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
		expect(view.index).toEqual({});
		expect(view.downloading[episode.id]).toBeUndefined();
		expect(offline.resolve(episode)).toEqual({ url: episode.audioUrl, local: false });
		expect(mocks.addToast).toHaveBeenCalledWith({
			message: 'Could not store this episode offline.',
			type: 'error',
			autoDismissMs: 4000,
		});
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});

	it('resolve returns the local URL with local true for a hydrated entry', async () => {
		const entry = makeEntry();
		await saveOfflineEntry(entry);

		await offline.hydrate();

		expect(offline.resolve({ id: entry.episodeId, audioUrl: entry.audioUrl })).toEqual({
			url: 'blob:mock-1',
			local: true,
		});
	});

	it('resolve falls back to the remote audioUrl with local false when no copy exists', () => {
		const episode = makeEpisode();

		expect(offline.resolve(episode)).toEqual({ url: episode.audioUrl, local: false });
	});

	it('resolve falls back to the remote audioUrl before hydrate has resolved a playable URL', () => {
		const entry = makeEntry();
		view.index = { [entry.episodeId]: entry };

		expect(offline.resolve({ id: entry.episodeId, audioUrl: entry.audioUrl })).toEqual({
			url: entry.audioUrl,
			local: false,
		});
	});

	it('hydrate loads every entry and resolves its playable URL', async () => {
		const a = makeEntry({ episodeId: '1:a' });
		const b = makeEntry({ episodeId: '1:b', audioUrl: 'https://example.com/b.mp3' });
		await saveOfflineEntry(a);
		await saveOfflineEntry(b);

		await offline.hydrate();

		expect(mocks.readFile).toHaveBeenCalledTimes(2);
		expect(view.index).toEqual({ [a.episodeId]: a, [b.episodeId]: b });
		expect(offline.resolve({ id: '1:a', audioUrl: a.audioUrl })).toEqual({
			url: 'blob:mock-1',
			local: true,
		});
		expect(offline.resolve({ id: '1:b', audioUrl: b.audioUrl })).toEqual({
			url: 'blob:mock-2',
			local: true,
		});
	});

	it('hydrate drops an index entry whose file cannot be resolved', async () => {
		const good = makeEntry({ episodeId: '1:good' });
		const bad = makeEntry({ episodeId: '1:bad', audioUrl: 'https://example.com/bad.mp3' });
		await saveOfflineEntry(good);
		await saveOfflineEntry(bad);
		mocks.readFile.mockImplementation(async ({ path }: { path: string }) => {
			if (path === bad.path) throw new Error('missing file');
			return { data: new Blob(['audio']) };
		});

		await offline.hydrate();
		await flush();

		expect(view.index).toEqual({ [good.episodeId]: good });
		expect(offline.resolve({ id: bad.episodeId, audioUrl: bad.audioUrl })).toEqual({
			url: bad.audioUrl,
			local: false,
		});
		await expect(loadOfflineEntries()).resolves.toEqual([good]);
	});

	it('remove deletes the file, revokes the web object URL and drops the entry', async () => {
		const episode = makeEpisode();
		await offline.download(7, episode);
		const entry = view.index[episode.id];
		mocks.deleteFile.mockClear();
		revokeObjectURL.mockClear();

		await offline.remove(episode);

		expect(mocks.deleteFile).toHaveBeenCalledWith({
			path: entry.path,
			directory: Directory.Data,
		});
		expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
		expect(view.index).toEqual({});
		expect(offline.resolve(episode)).toEqual({ url: episode.audioUrl, local: false });
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});

	it('remove deletes the entry matched by audioUrl under its stored episodeId', async () => {
		const stored = makeEntry({
			episodeId: '12:old-id',
			podcastId: 7,
			audioUrl: 'https://example.com/same.mp3',
		});
		await saveOfflineEntry(stored);
		await offline.hydrate();
		const drifted = makeEpisode({
			id: '12:new-id',
			audioUrl: 'https://example.com/same.mp3',
		});
		mocks.deleteFile.mockClear();

		await offline.remove(drifted);

		expect(mocks.deleteFile).toHaveBeenCalledWith({
			path: offlinePathFor('12:old-id'),
			directory: Directory.Data,
		});
		expect(mocks.deleteFile).not.toHaveBeenCalledWith({
			path: offlinePathFor('12:new-id'),
			directory: Directory.Data,
		});
		expect(view.index).toEqual({});
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});

	it('removeAllForPodcast removes every entry of that podcast only, revoking their URLs', async () => {
		const a = makeEntry({ episodeId: '1:a', podcastId: 1 });
		const b = makeEntry({
			episodeId: '1:b',
			podcastId: 1,
			audioUrl: 'https://example.com/b.mp3',
		});
		const other = makeEntry({
			episodeId: '2:c',
			podcastId: 2,
			audioUrl: 'https://example.com/c.mp3',
		});
		await saveOfflineEntry(a);
		await saveOfflineEntry(b);
		await saveOfflineEntry(other);
		await offline.hydrate();
		mocks.deleteFile.mockClear();
		revokeObjectURL.mockClear();

		await expect(offline.removeAllForPodcast(1)).resolves.toBe(2);

		expect(mocks.deleteFile).toHaveBeenCalledTimes(2);
		expect(revokeObjectURL).toHaveBeenCalledTimes(2);
		expect(view.index).toEqual({ [other.episodeId]: other });
		expect(offline.resolve({ id: other.episodeId, audioUrl: other.audioUrl })).toEqual({
			url: 'blob:mock-3',
			local: true,
		});
		expect(offline.resolve({ id: a.episodeId, audioUrl: a.audioUrl })).toEqual({
			url: a.audioUrl,
			local: false,
		});
		await expect(loadOfflineEntries()).resolves.toEqual([other]);
	});

	it('download called while hydrate is in flight keeps the new entry in the index and store', async () => {
		const existing = makeEntry({ episodeId: '1:a', podcastId: 1 });
		await saveOfflineEntry(existing);
		const pending = deferred<{ data: Blob }>();
		mocks.readFile.mockImplementation(({ path }: { path: string }) =>
			path === existing.path ? pending.promise : Promise.resolve({ data: new Blob(['audio']) }),
		);

		const hydrating = offline.hydrate();
		await vi.waitFor(() =>
			expect(mocks.readFile).toHaveBeenCalledWith({
				path: existing.path,
				directory: Directory.Data,
			}),
		);

		const episode = makeEpisode({ id: '9:new', audioUrl: 'https://example.com/new.mp3' });
		const downloading = offline.download(9, episode);
		await flush();
		expect(mocks.downloadFile).not.toHaveBeenCalled();

		pending.resolve({ data: new Blob(['audio']) });
		await hydrating;
		await downloading;

		expect(view.index[existing.episodeId]).toEqual(existing);
		expect(view.index[episode.id]).toMatchObject({ episodeId: episode.id, podcastId: 9 });
		const stored = await loadOfflineEntries();
		expect(stored).toHaveLength(2);
		expect(stored).toEqual(expect.arrayContaining([existing, view.index[episode.id]]));
		expect(offline.resolve(episode).local).toBe(true);
		expect(offline.resolve(episode).url).toMatch(/^blob:/);
		expect(offline.resolve({ id: existing.episodeId, audioUrl: existing.audioUrl }).local).toBe(
			true,
		);
	});

	it('remove called while hydrate is in flight removes the entry from the index and store', async () => {
		const entry = makeEntry({ episodeId: '1:a', podcastId: 1 });
		await saveOfflineEntry(entry);
		const pending = deferred<{ data: Blob }>();
		mocks.readFile.mockImplementation(({ path }: { path: string }) =>
			path === entry.path ? pending.promise : Promise.resolve({ data: new Blob(['audio']) }),
		);

		const hydrating = offline.hydrate();
		await vi.waitFor(() =>
			expect(mocks.readFile).toHaveBeenCalledWith({ path: entry.path, directory: Directory.Data }),
		);
		mocks.deleteFile.mockClear();

		const removing = offline.remove({ id: entry.episodeId, audioUrl: entry.audioUrl });
		await flush();
		expect(mocks.deleteFile).not.toHaveBeenCalled();

		pending.resolve({ data: new Blob(['audio']) });
		await hydrating;
		await removing;

		expect(view.index).toEqual({});
		expect(mocks.deleteFile).toHaveBeenCalledWith({
			path: entry.path,
			directory: Directory.Data,
		});
		expect(offline.resolve({ id: entry.episodeId, audioUrl: entry.audioUrl })).toEqual({
			url: entry.audioUrl,
			local: false,
		});
		await expect(loadOfflineEntries()).resolves.toEqual([]);
	});
});
