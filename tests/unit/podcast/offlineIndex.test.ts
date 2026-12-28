import { describe, it, expect } from 'vitest';
import {
	offlinePathFor,
	findOfflineEntry,
	offlineRowState,
	entriesForPodcast,
	hasOfflineForPodcast,
	type OfflineEntry,
	type OfflineIndex,
} from '$lib/podcast/offlineIndex';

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

const indexOf = (...entries: OfflineEntry[]): OfflineIndex =>
	Object.fromEntries(entries.map((entry) => [entry.episodeId, entry]));

describe('offlinePathFor', () => {
	it('returns the same name for the same episode id', () => {
		expect(offlinePathFor('12:guid-1')).toBe(offlinePathFor('12:guid-1'));
	});

	it('returns different names for different episode ids', () => {
		expect(offlinePathFor('12:guid-1')).not.toBe(offlinePathFor('12:guid-2'));
	});

	it('returns a name with no path separator for an id holding ":" and "/"', () => {
		const name = offlinePathFor('12:https://example.com/a?b=1&c=2');

		expect(name).not.toContain('/');
		expect(name).not.toContain('\\');
		expect(name).not.toContain('..');
		expect(name).toMatch(/^[a-z0-9.-]+$/);
	});
});

describe('findOfflineEntry', () => {
	it('returns the entry keyed by the episode id', () => {
		const entry = makeEntry();
		const index = indexOf(entry);

		expect(findOfflineEntry(index, { id: entry.episodeId, audioUrl: 'https://other/url.mp3' })).toBe(entry);
	});

	it('falls back to an audioUrl match when the id changed across a feed refresh', () => {
		const entry = makeEntry({ episodeId: '12:old-guid' });
		const index = indexOf(entry);

		expect(findOfflineEntry(index, { id: '12:new-guid', audioUrl: entry.audioUrl })).toBe(entry);
	});

	it('returns undefined for an unknown episode', () => {
		const index = indexOf(makeEntry());

		expect(findOfflineEntry(index, { id: '12:nope', audioUrl: 'https://example.com/nope.mp3' })).toBeUndefined();
	});
});

describe('offlineRowState', () => {
	it('returns "remote" when nothing is stored and nothing is downloading', () => {
		expect(offlineRowState({}, {}, { id: '12:guid-1', audioUrl: 'https://example.com/audio-1.mp3' })).toBe('remote');
	});

	it('returns "downloading" while the id is in the downloading set, even when an entry exists', () => {
		const entry = makeEntry();
		const index = indexOf(entry);

		expect(offlineRowState(index, { [entry.episodeId]: true }, { id: entry.episodeId, audioUrl: entry.audioUrl })).toBe('downloading');
	});

	it('returns "offline" for an entry matched by audioUrl fallback', () => {
		const entry = makeEntry({ episodeId: '12:old-guid' });
		const index = indexOf(entry);

		expect(offlineRowState(index, {}, { id: '12:new-guid', audioUrl: entry.audioUrl })).toBe('offline');
	});
});

describe('entriesForPodcast', () => {
	it('returns only entries whose podcastId matches', () => {
		const mine = makeEntry({ episodeId: '12:guid-1', podcastId: 7 });
		const other = makeEntry({ episodeId: '13:guid-1', podcastId: 8 });
		const index = indexOf(mine, other);

		expect(entriesForPodcast(index, 7)).toEqual([mine]);
	});
});

describe('hasOfflineForPodcast', () => {
	it('is false for a podcast with no entries and true with one', () => {
		const entry = makeEntry({ podcastId: 7 });
		const index = indexOf(entry);

		expect(hasOfflineForPodcast(index, 7)).toBe(true);
		expect(hasOfflineForPodcast(index, 9)).toBe(false);
	});
});
