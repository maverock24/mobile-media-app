/**
 * Incremental search index for the music browse view.
 *
 * This logic used to live inline in a `$effect` in `Mp3PlayerView.svelte`, keyed
 * on `allFiles.length`. A length key cannot see two things: a replacement that
 * keeps the length (one file added plus one removed between two publishes) and
 * an in-place replacement of a row. The key is now the publish revision D9
 * settled on, which every publish of `allFiles` bumps:
 *
 *  - the revision moved and the new list is a strict append of the old one:
 *    sort the tail and merge it in;
 *  - the revision moved and the list is anything else (a shrink, an equal-length
 *    replacement, an in-place replacement): rebuild;
 *  - the revision did not move: the entries are already current.
 *
 * The append check compares against `files`, the list the entries were built
 * from, so it sees the published rows rather than the sorted entries.
 *
 * `sortOrder` is part of the identity too. The entries are stored pre-sorted, so an
 * index built under one order is wrong under another even when the list and the
 * revision are untouched (the user changed the order in Settings). A changed order
 * rebuilds: the existing entries are in the old order, so there is nothing to merge.
 *
 * The entries are the library's own rows, sorted — no wrapper, no stored haystack.
 * A search builds the haystack per file while it scans (`fileHaystack`), so the
 * index costs one pointer per file and nothing more.
 *
 * The merge is a sort-avoidance path only: it keeps an incremental scan from
 * re-sorting the whole growing array on every batch. Since build and merge now
 * hand back the same row objects, a caller cannot tell the two apart, and the
 * tests can no longer see the difference either — they pin the merge through
 * `mergeSearchIndex` directly.
 */
import { parseFilename, sortFiles, type StoredAudioFile } from '$lib/models/music';

export type SearchIndexSortOrder = 'filename' | 'title' | 'artist';

/** The index, the publish revision it is current for, and the list behind it. */
export type SearchIndex = {
	entries: StoredAudioFile[];
	revision: number;
	files: StoredAudioFile[];
	/** The order `entries` is sorted under. `null` on an empty index, so the first
	 *  update always builds instead of trusting an order it never applied. */
	sortOrder: SearchIndexSortOrder | null;
};

export function createSearchIndex(): SearchIndex {
	return { entries: [], revision: -1, files: [], sortOrder: null };
}

/**
 * The lowercase `name title artist` string a search scans: the name as it is,
 * plus the title and artist `parseFilename` reads out of it.
 */
export function fileHaystack(file: StoredAudioFile): string {
	const { title, artist } = parseFilename(file.name);
	return `${file.name} ${title} ${artist}`.toLowerCase();
}

/** Sort the whole array. */
export function buildSearchIndex(
	allFiles: StoredAudioFile[],
	sortOrder: SearchIndexSortOrder,
): StoredAudioFile[] {
	return sortFiles(allFiles, sortOrder);
}

/** Sort an incoming batch and merge it into the pre-sorted index. */
export function mergeSearchIndex(
	existing: StoredAudioFile[],
	incoming: StoredAudioFile[],
	sortOrder: SearchIndexSortOrder,
): StoredAudioFile[] {
	const newEntries = sortFiles(incoming, sortOrder);
	// Merge the pre-sorted index with the new sorted batch
	const merged = new Array(existing.length + newEntries.length);
	let ei = 0, ii = 0, mi = 0;
	const getKey = (file: StoredAudioFile) => {
		if (sortOrder === 'title') return parseFilename(file.name).title;
		if (sortOrder === 'artist') return parseFilename(file.name).artist;
		return file.name;
	};
	while (ei < existing.length && ii < newEntries.length) {
		const aKey = getKey(existing[ei]);
		const bKey = getKey(newEntries[ii]);
		if (aKey.localeCompare(bKey, undefined, { numeric: true }) <= 0) {
			merged[mi++] = existing[ei++];
		} else {
			merged[mi++] = newEntries[ii++];
		}
	}
	while (ei < existing.length) merged[mi++] = existing[ei++];
	while (ii < newEntries.length) merged[mi++] = newEntries[ii++];
	return merged;
}

/**
 * True when `next` is `prev` with rows appended and every previous row still the
 * same object at the same index — the one shape a merge is safe on.
 */
function isStrictAppend(next: StoredAudioFile[], prev: StoredAudioFile[]): boolean {
	if (next.length <= prev.length) return false;
	for (let i = 0; i < prev.length; i += 1) {
		if (next[i] !== prev[i]) return false;
	}
	return true;
}

/**
 * Advance the index to `allFiles` as published under `revision`.
 *
 *  - the revision did not move, the list is the same array and `sortOrder` is the
 *    one the entries were built under: no-op;
 *  - a strict append under an unchanged `sortOrder`: sort only the tail past the
 *    previous list and merge it;
 *  - anything else (a shrink, an equal-length replacement, an in-place
 *    replacement, a changed sort order): sort the whole list again.
 *
 * The `allFiles === index.files` half of the no-op check covers the sources that
 * publish the list without a revision sink (the Drive library and the file ops),
 * so a missed bump falls through to the append/rebuild decision instead of
 * leaving stale entries behind.
 */
export function updateSearchIndex(
	index: SearchIndex,
	allFiles: StoredAudioFile[],
	revision: number,
	sortOrder: SearchIndexSortOrder,
): SearchIndex {
	const sortOrderChanged = sortOrder !== index.sortOrder;
	if (!sortOrderChanged && revision === index.revision && allFiles === index.files) return index;
	const previous = index.files;
	if (!sortOrderChanged && isStrictAppend(allFiles, previous)) {
		const newSlice = allFiles.slice(previous.length);
		return { entries: mergeSearchIndex(index.entries, newSlice, sortOrder), revision, files: allFiles, sortOrder };
	}
	// A shrink (a delete) lands here too: the previous rows are no longer the
	// prefix of the list, and slicing past the new end would keep the deleted
	// file forever. So does a changed sort order: the entries are in the old one.
	return { entries: buildSearchIndex(allFiles, sortOrder), revision, files: allFiles, sortOrder };
}
