// Radio play history — the newest stations the listener started, one row per
// station, kept in the persisted `radio-data` store.
//
// Pure functions so the de-duplication, the cap and the relative-time wording
// can be unit tested without a device, a stream or a clock.
import type { RadioHistoryEntry, RadioStation } from '$lib/stores/settings.svelte';

/** Newest 25 entries. The list is localStorage-backed, so it stays bounded. */
export const RADIO_HISTORY_LIMIT = 25;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Record a play: the station moves to the top of the list, its play count grows,
 * and anything past RADIO_HISTORY_LIMIT falls off the end.
 */
export function recordRadioPlay(
	history: readonly RadioHistoryEntry[],
	station: RadioStation,
	playedAt: number
): RadioHistoryEntry[] {
	const previous = history.find((entry) => entry.station.stationuuid === station.stationuuid);
	const entry: RadioHistoryEntry = {
		station,
		playedAt,
		playCount: (previous?.playCount ?? 0) + 1,
	};
	const rest = history.filter((item) => item.station.stationuuid !== station.stationuuid);
	return [entry, ...rest].slice(0, RADIO_HISTORY_LIMIT);
}

export function removeRadioHistoryEntry(
	history: readonly RadioHistoryEntry[],
	stationuuid: string
): RadioHistoryEntry[] {
	return history.filter((entry) => entry.station.stationuuid !== stationuuid);
}

function normalizeStation(value: unknown): RadioStation | null {
	if (!value || typeof value !== 'object') return null;
	const station = value as Partial<RadioStation>;
	if (typeof station.stationuuid !== 'string' || station.stationuuid === '') return null;
	if (typeof station.url_resolved !== 'string' || station.url_resolved === '') return null;
	return {
		stationuuid: station.stationuuid,
		name: typeof station.name === 'string' ? station.name : station.stationuuid,
		url_resolved: station.url_resolved,
		favicon: typeof station.favicon === 'string' ? station.favicon : '',
		country: typeof station.country === 'string' ? station.country : '',
		tags: typeof station.tags === 'string' ? station.tags : '',
		codec: typeof station.codec === 'string' ? station.codec : '',
		bitrate: Number.isFinite(station.bitrate) ? Number(station.bitrate) : 0,
		votes: Number.isFinite(station.votes) ? Number(station.votes) : 0,
	};
}

/**
 * Tolerate a corrupt `radio-data.history` rather than rendering or playing on
 * top of it. The store is localStorage-backed and older or partially written
 * blobs reach us as anything at all: absent (a blob from before history)
 * merges to the default array, but `null`, a number or an array of junk does
 * not, and a `null` there aborts the Radio view's render and the station tap.
 *
 * Drops entries without a usable station, keeps the first of each station (a
 * duplicate key would be fatal to the keyed `#each`), repairs a missing
 * timestamp or count, and re-applies the cap. Same shape of guard the pairings
 * store uses for a corrupt `pairs`.
 */
export function normalizeRadioHistory(value: unknown): RadioHistoryEntry[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const entries: RadioHistoryEntry[] = [];

	for (const item of value) {
		if (!item || typeof item !== 'object') continue;
		const raw = item as Partial<RadioHistoryEntry>;
		const station = normalizeStation(raw.station);
		if (!station || seen.has(station.stationuuid)) continue;
		seen.add(station.stationuuid);
		entries.push({
			station,
			playedAt: Number.isFinite(raw.playedAt) ? Number(raw.playedAt) : 0,
			playCount: Number.isFinite(raw.playCount) && Number(raw.playCount) > 0
				? Math.trunc(Number(raw.playCount))
				: 1,
		});
	}

	return entries.slice(0, RADIO_HISTORY_LIMIT);
}

/** Since when a station was played, in the shortest form that stays unambiguous. */
export function formatRadioPlayedAt(playedAt: number, now: number): string {
	if (!Number.isFinite(playedAt)) return 'unknown';
	const elapsed = now - playedAt;
	if (elapsed < 60_000) return 'just now';

	const played = new Date(playedAt);
	const today = new Date(now);
	const sameDay =
		played.getFullYear() === today.getFullYear() &&
		played.getMonth() === today.getMonth() &&
		played.getDate() === today.getDate();
	if (sameDay) {
		const minutes = Math.floor(elapsed / 60_000);
		return minutes < 60 ? `${minutes} min ago` : `${Math.floor(elapsed / 3_600_000)} h ago`;
	}

	const yesterday = new Date(now - 86_400_000);
	const wasYesterday =
		played.getFullYear() === yesterday.getFullYear() &&
		played.getMonth() === yesterday.getMonth() &&
		played.getDate() === yesterday.getDate();
	if (wasYesterday) return 'Yesterday';

	return `${played.getDate()} ${MONTHS[played.getMonth()]}`;
}
