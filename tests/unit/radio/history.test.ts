import { describe, expect, it } from 'vitest';
import type { RadioHistoryEntry, RadioStation } from '$lib/stores/settings.svelte';
import {
	formatRadioPlayedAt,
	normalizeRadioHistory,
	RADIO_HISTORY_LIMIT,
	recordRadioPlay,
	removeRadioHistoryEntry,
} from '$lib/radio/history';

function station(uuid: string, name = uuid): RadioStation {
	return {
		stationuuid: uuid,
		name,
		url_resolved: `https://example.test/${uuid}`,
		favicon: '',
		country: 'UK',
		tags: 'test',
		codec: 'MP3',
		bitrate: 128,
		votes: 0,
	};
}

function entry(uuid: string, playedAt: number, playCount = 1): RadioHistoryEntry {
	return { station: station(uuid, `Radio ${uuid.toUpperCase()}`), playedAt, playCount };
}

describe('recordRadioPlay', () => {
	it('puts a new station at the top', () => {
		const history = recordRadioPlay([entry('a', 1_000)], station('b'), 2_000);
		expect(history.map((item) => item.station.stationuuid)).toEqual(['b', 'a']);
		expect(history[0]).toMatchObject({ playedAt: 2_000, playCount: 1 });
	});

	it('moves a replayed station to the top and counts the play', () => {
		const history = recordRadioPlay(
			[entry('c', 3_000), entry('b', 2_000), entry('a', 1_000, 3)],
			station('a', 'Radio A'),
			4_000
		);
		expect(history.map((item) => item.station.stationuuid)).toEqual(['a', 'c', 'b']);
		expect(history[0]).toMatchObject({ playedAt: 4_000, playCount: 4 });
	});

	it('keeps only the newest entries once the cap is reached', () => {
		let history: RadioHistoryEntry[] = [];
		for (let index = 0; index < RADIO_HISTORY_LIMIT + 5; index += 1) {
			history = recordRadioPlay(history, station(`s${index}`), index);
		}
		expect(history).toHaveLength(RADIO_HISTORY_LIMIT);
		expect(history[0].station.stationuuid).toBe(`s${RADIO_HISTORY_LIMIT + 4}`);
		expect(history.some((item) => item.station.stationuuid === 's0')).toBe(false);
	});

	it('stores the station object it was handed', () => {
		const played = station('a', 'Radio A');
		const history = recordRadioPlay([], played, 1_000);
		expect(history[0].station).toBe(played);
	});
});

describe('normalizeRadioHistory', () => {
	it('treats anything that is not a list as an empty history', () => {
		for (const value of [undefined, null, 5, 'abc', {}, { 0: 'a' }]) {
			expect(normalizeRadioHistory(value)).toEqual([]);
		}
	});

	it('keeps a blob written before history existed', () => {
		expect(normalizeRadioHistory(undefined)).toEqual([]);
	});

	it('drops entries with no usable station and keeps the rest', () => {
		const valid = entry('a', 1_000);
		const history = normalizeRadioHistory([
			null,
			5,
			{},
			{ station: null, playedAt: 1, playCount: 1 },
			{ station: { stationuuid: 'x' }, playedAt: 1, playCount: 1 },
			valid,
		]);
		expect(history).toHaveLength(1);
		expect(history[0].station.stationuuid).toBe('a');
	});

	it('keeps the first entry of a duplicated station, since a duplicate key breaks the keyed list', () => {
		const history = normalizeRadioHistory([entry('a', 2_000, 2), entry('a', 1_000, 1)]);
		expect(history).toHaveLength(1);
		expect(history[0].playedAt).toBe(2_000);
	});

	it('repairs a missing timestamp and count', () => {
		const history = normalizeRadioHistory([
			{ station: station('a'), playedAt: 'yesterday', playCount: -4 },
		]);
		expect(history[0]).toMatchObject({ playedAt: 0, playCount: 1 });
	});

	it('re-applies the cap to an oversized stored list', () => {
		const stored = Array.from({ length: RADIO_HISTORY_LIMIT + 3 }, (_, index) => entry(`s${index}`, index));
		expect(normalizeRadioHistory(stored)).toHaveLength(RADIO_HISTORY_LIMIT);
	});
});

describe('removeRadioHistoryEntry', () => {
	it('drops only the named station', () => {
		const history = removeRadioHistoryEntry([entry('a', 1), entry('b', 2), entry('c', 3)], 'b');
		expect(history.map((item) => item.station.stationuuid)).toEqual(['a', 'c']);
	});

	it('leaves the list alone when the station is absent', () => {
		const history = [entry('a', 1)];
		expect(removeRadioHistoryEntry(history, 'zz')).toEqual(history);
	});
});

describe('formatRadioPlayedAt', () => {
	const now = new Date(2026, 2, 15, 21, 30).getTime(); // 15 Mar 2026, 21:30 local

	it('says just now under a minute', () => {
		expect(formatRadioPlayedAt(now - 20_000, now)).toBe('just now');
	});

	it('counts minutes, then hours, within the same day', () => {
		expect(formatRadioPlayedAt(now - 12 * 60_000, now)).toBe('12 min ago');
		expect(formatRadioPlayedAt(now - 3 * 3_600_000, now)).toBe('3 h ago');
	});

	it('names yesterday and then the date', () => {
		expect(formatRadioPlayedAt(new Date(2026, 2, 14, 22, 0).getTime(), now)).toBe('Yesterday');
		expect(formatRadioPlayedAt(new Date(2026, 2, 3, 9, 0).getTime(), now)).toBe('3 Mar');
	});

	it('treats a clock that went backwards as just now', () => {
		expect(formatRadioPlayedAt(now + 5_000, now)).toBe('just now');
	});
});
