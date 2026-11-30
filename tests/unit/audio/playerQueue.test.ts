/**
 * Queue replacement must hand back the object URLs it drops.
 *
 * `loadQueue` replaces `state.tracks` with fresh objects, so a `cleanup` closure
 * on an outgoing track never runs unless the module runs it explicitly. Those
 * closures are the revocation path for the Blob URLs the view creates, and an
 * unrevoked URL pins its whole file in the Blob registry for the rest of the
 * session. The restore, warm-walk and rescan paths all rebuild the queue through
 * `load()`, which is exactly the path that used to drop them.
 */
import { describe, expect, it, vi } from 'vitest';
import { createPlayer, type PlayerSettings } from '$lib/audio/player.svelte';
import type { StoredAudioFile } from '$lib/models/music';

function settings(): PlayerSettings {
	return {
		lastTrackIndex: 0,
		lastTrackKey: '',
		lastTrackTimestamp: 0,
		isRepeat: false,
		isShuffle: false,
		rewindOnPrev: false,
		sortOrder: 'name-asc',
	};
}

function file(name: string): StoredAudioFile {
	return {
		name,
		// `getTrackKey` keys web/native files on the relative path, so the fixture needs
		// one or every file shares the key "n:undefined".
		relativePath: name,
		path: `content://music/${name}`,
		size: 1024,
		source: 'native',
		mimeType: 'audio/mpeg',
	} as StoredAudioFile;
}

function makePlayer() {
	return createPlayer({
		settings: settings(),
		resolveUrl: async (source) => `blob:${source.name}`,
		createAudio: () => document.createElement('audio'),
	});
}

/** Attach a revocation path to a queued track, the way the view's URL seam does. */
function attachCleanup(player: ReturnType<typeof makePlayer>, index: number): () => void {
	const cleanup = vi.fn();
	player.state.tracks[index].cleanup = cleanup;
	player.state.tracks[index].url = `blob:${player.state.tracks[index].filename}`;
	return cleanup;
}

describe('player.loadQueue', () => {
	it('runs the revocations of the queue it replaces', () => {
		const player = makePlayer();
		player.load([file('a.mp3'), file('b.mp3'), file('c.mp3')]);
		const first = attachCleanup(player, 0);
		const second = attachCleanup(player, 1);

		player.load([file('d.mp3')]);

		expect(first).toHaveBeenCalledTimes(1);
		expect(second).toHaveBeenCalledTimes(1);
	});

	it('keeps the playing track and its URL when the caller asks to keep it', () => {
		const player = makePlayer();
		player.load([file('a.mp3'), file('b.mp3')]);
		const playing = attachCleanup(player, 0);
		player.state.currentIndex = 0;

		player.load([file('a.mp3'), file('b.mp3'), file('c.mp3')], { keepCurrent: true });

		expect(playing).not.toHaveBeenCalled();
		expect(player.state.tracks[0].url).toBe('blob:a.mp3');
		expect(player.state.tracks[0].cleanup).toBe(playing);
		// ...and it is still the current track, so the element's source survives.
		expect(player.state.currentIndex).toBe(0);
	});

	it('releases the rest of the queue even when one track is kept', () => {
		const player = makePlayer();
		player.load([file('a.mp3'), file('b.mp3'), file('c.mp3')]);
		const kept = attachCleanup(player, 0);
		const dropped = attachCleanup(player, 2);
		player.state.currentIndex = 0;

		player.load([file('a.mp3'), file('b.mp3')], { keepCurrent: true });

		expect(kept).not.toHaveBeenCalled();
		expect(dropped).toHaveBeenCalledTimes(1);
	});

	it('releases the kept track too when it is no longer in the new queue', () => {
		const player = makePlayer();
		player.load([file('a.mp3'), file('b.mp3')]);
		const gone = attachCleanup(player, 0);
		player.state.currentIndex = 0;

		player.load([file('b.mp3')], { keepCurrent: true });

		expect(gone).toHaveBeenCalledTimes(1);
		expect(player.state.tracks.every((track) => track.url === '')).toBe(true);
	});

	it('survives a cleanup that throws, releasing the rest', () => {
		const player = makePlayer();
		player.load([file('a.mp3'), file('b.mp3')]);
		player.state.tracks[0].cleanup = () => { throw new Error('revoke failed'); };
		const second = attachCleanup(player, 1);

		expect(() => player.load([file('c.mp3')])).not.toThrow();
		expect(second).toHaveBeenCalledTimes(1);
	});
});
