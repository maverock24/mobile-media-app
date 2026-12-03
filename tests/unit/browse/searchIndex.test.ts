import { describe, it, expect, vi } from 'vitest';
import type { StoredAudioFile } from '$lib/models/music';
import {
	buildSearchIndex,
	createSearchIndex,
	fileHaystack,
	mergeSearchIndex,
	updateSearchIndex,
	type SearchIndex,
} from '$lib/browse/searchIndex';

// The merge path and the rebuild path hand back the same rows in the same order,
// so an assertion on the result cannot see which branch ran. This spy can: on a
// strict append `sortFiles` must receive only the tail, never the whole list.
// Everything else in `$lib/models/music` keeps its real implementation.
const sortFilesSpy = vi.hoisted(() => vi.fn());
vi.mock('$lib/models/music', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/models/music')>();
	sortFilesSpy.mockImplementation(actual.sortFiles);
	return { ...actual, sortFiles: sortFilesSpy };
});

// The incremental search index is keyed on the publish revision (D9), not on
// `allFiles.length`. A revision that did not move is a no-op; a revision that
// moved is a merge only when the new list is a strict append of the old one and
// a rebuild otherwise. Every publish in `deviceLibrary.svelte.ts` bumps it.
// The index stores the library's own rows, so the file objects are the identity.

const native = (name: string): StoredAudioFile => ({
	source: 'native',
	name,
	relativePath: name,
	path: `/sdcard/${name}`,
	mimeType: 'audio/mpeg',
});

const names = (index: SearchIndex) => index.entries.map((f) => f.name);

/** The first build: no previous revision, so the whole list is indexed. */
const build = (files: StoredAudioFile[], revision = 1): SearchIndex =>
	updateSearchIndex(createSearchIndex(), files, revision, 'filename');

describe('search index', () => {
	it('replaces the index when one file is added and another removed', () => {
		// The length stays at 2, which is exactly what the old length key could not
		// see: the publish swapped b.mp3 for c.mp3 and the index kept b.mp3.
		const first = build([native('a.mp3'), native('b.mp3')], 1);
		const replaced = updateSearchIndex(first, [native('a.mp3'), native('c.mp3')], 2, 'filename');

		expect(names(replaced)).toEqual(['a.mp3', 'c.mp3']);
		expect(names(replaced)).not.toContain('b.mp3');
		expect(replaced.revision).toBe(2);
	});

	it('an in-place replacement is visible to the next search', () => {
		// The publish reuses the array and swaps one row for a renamed copy, so the
		// length, the array identity and every surviving row are unchanged. Only the
		// revision moves, and it has to be enough.
		const files = [native('a.mp3'), native('b.mp3')];
		const first = updateSearchIndex(createSearchIndex(), files, 1, 'filename');
		expect(names(first)).toEqual(['a.mp3', 'b.mp3']);

		files[1] = native('c.mp3');
		const replaced = updateSearchIndex(first, files, 2, 'filename');

		expect(names(replaced)).toEqual(['a.mp3', 'c.mp3']);
		expect(replaced.revision).toBe(2);
	});

	it('an append still merges instead of rebuilding', () => {
		// The update lands on the merge branch and the tail is sorted into place.
		// Row identity is asserted on `mergeSearchIndex` below, where it still says
		// something: a rebuild now hands back the same row objects too.
		const files = [native('a.mp3'), native('c.mp3')];
		const first = build(files, 1);
		const appended = updateSearchIndex(first, [...files, native('d.mp3')], 2, 'filename');

		expect(names(appended)).toEqual(['a.mp3', 'c.mp3', 'd.mp3']);
		expect(appended.entries.length).toBe(3);
		expect(appended.revision).toBe(2);
	});

	it('an append sorts only the new tail, not the whole list', () => {
		// The dispatch, not the result: a rebuild would produce the same rows in the
		// same order, so only the argument handed to `sortFiles` shows the merge.
		const files = [native('a.mp3'), native('b.mp3'), native('c.mp3')];
		const first = build(files, 1);
		sortFilesSpy.mockClear();

		const appended = updateSearchIndex(first, [...files, native('d.mp3')], 2, 'filename');

		expect(names(appended)).toEqual(['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']);
		expect(sortFilesSpy).toHaveBeenCalledTimes(1);
		const [sorted] = sortFilesSpy.mock.calls[0] as unknown as [StoredAudioFile[]];
		expect(sorted.length).toBe(1);
		expect(sorted[0].name).toBe('d.mp3');
	});

	it('a merge keeps the index ordered, not just appended', () => {
		// The merged comparator uses `{ numeric: true }`, so the new batch lands in
		// its sorted position instead of after the existing entries. The existing
		// rows come through by identity, which is the contract the strict-append
		// rule and `allFiles === index.files` both rely on.
		const existing = [native('a.mp3'), native('c.mp3')];
		const merged = mergeSearchIndex(existing, [native('d.mp3'), native('b.mp3')], 'filename');

		expect(merged.map((f) => f.name)).toEqual(['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']);
		expect(merged[0]).toBe(existing[0]);
		expect(merged[2]).toBe(existing[1]);
	});

	it('a rebuild produces a sorted index with name, title and artist in the haystack', () => {
		const index = build([
			native('Track 10.mp3'),
			native('Some Artist - Some Title.mp3'),
			native('Track 2.mp3'),
		]);

		// Filename order, numeric-aware (Track 2 before Track 10).
		expect(names(index)).toEqual([
			'Some Artist - Some Title.mp3',
			'Track 2.mp3',
			'Track 10.mp3',
		]);

		// The haystack is no longer stored: it is built per file when searched.
		const haystack = fileHaystack(index.entries[0]);
		expect(haystack).toBe('some artist - some title.mp3 some title some artist');
		expect(haystack).toContain('some artist');
		expect(haystack).toContain('some title');
		expect(haystack).toBe(haystack.toLowerCase());
	});

	it('a merge interleaves by title and by artist, not by file name', () => {
		// Three rows whose name, title and artist orders all differ: name order is
		// B, C, M; title order is Aaa, Cccc, Zzz; artist order is Bbbb, Mmmm,
		// Unknown Artist (the row with no ` - ` separator). A `getKey` that fell back
		// to `file.name` would interleave on the wrong key in both cases below.
		const aaa = native('Mmmm - Aaa.mp3');
		const zzz = native('Bbbb - Zzz.mp3');
		const live = native('Cccc (Live).mp3');

		expect(buildSearchIndex([aaa, zzz, live], 'title').map((f) => f.name)).toEqual([
			'Mmmm - Aaa.mp3',
			'Cccc (Live).mp3',
			'Bbbb - Zzz.mp3',
		]);
		expect(buildSearchIndex([aaa, zzz, live], 'artist').map((f) => f.name)).toEqual([
			'Bbbb - Zzz.mp3',
			'Mmmm - Aaa.mp3',
			'Cccc (Live).mp3',
		]);

		// Existing entries are already in title order; the incoming `Zzz` sorts last.
		const byTitle = mergeSearchIndex([aaa, live], [zzz], 'title');
		expect(byTitle.map((f) => f.name)).toEqual(['Mmmm - Aaa.mp3', 'Cccc (Live).mp3', 'Bbbb - Zzz.mp3']);

		// Existing entries are in artist order; the incoming `Unknown Artist` last.
		const byArtist = mergeSearchIndex([zzz, aaa], [live], 'artist');
		expect(byArtist.map((f) => f.name)).toEqual(['Bbbb - Zzz.mp3', 'Mmmm - Aaa.mp3', 'Cccc (Live).mp3']);
	});

	it('a shrink resets the index', () => {
		const first = build([native('a.mp3'), native('b.mp3'), native('c.mp3')], 1);
		const shrunk = updateSearchIndex(first, [native('a.mp3')], 2, 'filename');

		expect(names(shrunk)).toEqual(['a.mp3']);
		expect(shrunk.entries.length).toBe(1);
	});

	it('a sort order change rebuilds the index', () => {
		// The list, the array identity and the revision are all unchanged; only the
		// order moved, which is what a Settings change does. The entries are stored
		// pre-sorted, so an identity of (revision, allFiles) alone would call this a
		// no-op and search would keep the old order.
		const files = [native('aaa - zzz.mp3'), native('bbb - aaa.mp3')];
		const first = build(files, 1);
		expect(names(first)).toEqual(['aaa - zzz.mp3', 'bbb - aaa.mp3']);

		const byTitle = updateSearchIndex(first, files, 1, 'title');

		// Filename order is `aaa - zzz` first; title order is `aaa` before `zzz`, so
		// the same two files come back reversed. A no-op would keep the old order.
		expect(names(byTitle)).toEqual(['bbb - aaa.mp3', 'aaa - zzz.mp3']);
		expect(byTitle.sortOrder).toBe('title');
		expect(byTitle.revision).toBe(1);
	});

	it('an unchanged sort order keeps the no-op fast path', () => {
		const files = [native('a.mp3'), native('b.mp3')];
		const first = build(files, 1);

		expect(updateSearchIndex(first, files, 1, 'filename')).toBe(first);
	});

	it('buildSearchIndex sorts a single batch on its own', () => {
		const entries = buildSearchIndex([native('b.mp3'), native('a.mp3')], 'filename');

		expect(entries.map((f) => f.name)).toEqual(['a.mp3', 'b.mp3']);
	});
});
