// States: docs/state/audio-playback-lifecycle.md — keep in sync

/**
 * Global media engine — shared now-playing state hub across Music, Podcast,
 * Radio, YouTube, and the Mixer.
 *
 * The engine does NOT own any <audio> element. Each view drives its own audio
 * element and reports state here via setNowPlaying()/updateTime() and the
 * per-source playing flags. The engine exists so the MiniPlayer, the browser
 * MediaSession, and the native Android MediaControls can observe a single
 * source of truth for what is playing, who owns it, and the transport
 * (play/pause/seek/skip) handlers of the active source.
 *
 * Audio exclusivity is enforced via registerAudioSource()/claimAudio(): each
 * source registers a stop-callback; starting a new source claims audio, which
 * invokes every other source's stop-callback so only one plays at a time.
 */

import { Capacitor } from '@capacitor/core';
import { untrack } from 'svelte';
import type { MediaItem, MediaSource } from '$lib/models/media';
import { MediaControls } from '$lib/native/media-controls';
import { addToast } from './toastStore.svelte';

/**
 * Background-resume trace. These lines are the only record of why a lock or a
 * screen-off either recovered playback or gave up, and they were what diagnosed
 * the last round of background bugs, so they stay in the source but out of the
 * release log: `import.meta.env.DEV` is false in a production build.
 */
function logBackground(...args: unknown[]): void {
	if (import.meta.env.DEV) console.log(...args);
}

// ─────────────────────────────────────────────────────────────────────────────
// Audio exclusivity — one source (music / podcast / radio / youtube / mixer)
// plays at a time, with one exception: Deck B is a mixing deck. It layers onto
// whatever is already playing and no source stops it, so B + any other source
// is always two-way legal. Views register a stop-callback; calling claimAudio
// pauses the others. Radio is special-cased: its stream lives in _streamAudio
// (below), which claimAudio tears down directly for non-radio claims. YouTube
// is NOT engine-owned — YoutubePanel drives its own <audio> element and reports
// state here, exactly like PodcastView does.
// ─────────────────────────────────────────────────────────────────────────────

type AudioSourceId = MediaSource | 'essay' | 'mixer' | 'musicA' | 'musicB';
const _stopFns: Partial<Record<AudioSourceId, () => void>> = {};

/** The playing flag each source owns. A claim clears the flag of every source it
 *  stopped, so no source can leave the MiniPlayer describing itself by forgetting
 *  its own clear: the podcast's stop callback used to rely on the element's
 *  'pause' event, which the same tick's `load()` can swallow, and the stale flag
 *  then kept `displayedSource` on the podcast while a deck played. A source may
 *  still clear its own flag; this is the backstop, not a replacement for a source
 *  suppressing its own auto-resume (which only that source can do). `music` and
 *  `essay` report through another source's flag, so they own none. */
const _playingFlag: Partial<Record<AudioSourceId,
	'musicPlayingA' | 'musicPlayingB' | 'podcastPlaying' | 'radioPlaying' | 'youtubePlaying' | 'mixerPlaying'>> = {
	musicA: 'musicPlayingA',
	musicB: 'musicPlayingB',
	podcast: 'podcastPlaying',
	radio: 'radioPlaying',
	youtube: 'youtubePlaying',
	mixer: 'mixerPlaying',
};

export function registerAudioSource(id: AudioSourceId, stopFn: () => void): void {
	_stopFns[id] = stopFn;
}

export function claimAudio(id: AudioSourceId): void {
	for (const other of Object.keys(_stopFns) as AudioSourceId[]) {
		if (other === id) continue;
		// Deck B is the mixing deck: it never stops another source, and no source
		// stops it. Every other combination stays exclusive.
		if (id === 'musicB' || other === 'musicB') continue;
		_stopFns[other]?.();
		const flag = _playingFlag[other];
		if (flag) mediaEngine[flag] = false;
	}
	// Stop any active live stream unless this is a radio or deck-B claim —
	// deck B can mix with radio.
	if (id !== 'radio' && id !== 'musicB') stopStreamAudio();
}

/**
 * Which feature view is on screen, so the MiniPlayer and the feature views agree
 * on what the transport controls drive. `music:youtube` is the YouTube sub-tab and
 * `music:pairs` the saved-scenes sub-tab, which owns no source of its own.
 * Weather/settings own no audio source; a transport claimed by the last visible
 * source stays active there.
 */
export type ActiveView =
	| 'music:A'
	| 'music:B'
	| 'music:pairs'
	| 'music:youtube'
	| 'podcasts'
	| 'radio'
	| 'weather'
	| 'settings';

// ─────────────────────────────────────────────────────────────────────────────
// Android background-recovery intent
// ─────────────────────────────────────────────────────────────────────────────
/**
 * True while the user wants playback and has not deliberately paused it.
 *
 * The Android background recovery is gated on this instead of the instantaneous
 * `isPlaying`, because the WebView pauses the <audio> element as part of the very
 * same lock/screen-off transition that delivers the `document` 'pause' event, and
 * that element pause can reach JS *before* the event does. Reading `isPlaying` at
 * event time then reports "not playing", the retry loop and the 5s watchdog get
 * torn down, and playback never comes back: locking the phone while the app is in
 * the foreground stops audio for good, while backgrounding the app first (where the
 * document event arrives before the WebView is hidden) keeps playing.
 *
 * Set when playback starts, cleared only by a deliberate pause: the in-app pause
 * buttons, the lock-screen/notification action, the sleep timer, or clear().
 */
let _userWantsPlayback = false;

/** Record a deliberate pause so the background recovery never restarts playback. */
export function markUserPaused(): void {
	_userWantsPlayback = false;
}

export interface NowPlayingState {
	item:        MediaItem | null;
	/** Derived: true when ANY source is actively playing. Read-only — each source
	 *  owns its own flag (musicPlaying/podcastPlaying/radioPlaying/mixerPlaying)
	 *  so a stale async 'pause'/'error' event from a just-stopped source can never
	 *  clobber another source's playing state (the Android WebView race that
	 *  caused radio/podcast/MP3 to stop immediately after starting). */
	readonly isPlaying: boolean;
	/** Derived: which source the MiniPlayer should show (see the getter). */
	readonly displayedSource: 'A' | 'B' | 'youtube' | 'podcast' | 'radio' | null;
	currentTime: number;    // seconds
	duration:    number;    // seconds
	source:      MediaSource | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Reactive state — read anywhere via `import { mediaEngine } from …`
// ─────────────────────────────────────────────────────────────────────────────
export const mediaEngine = $state<NowPlayingState & {
	// --- Per-source playing flags (isPlaying is derived from these) ---
	musicPlayingA:  boolean;
	musicPlayingB:  boolean;
	podcastPlaying: boolean;
	radioPlaying:   boolean;
	/** Current track of the radio stream, read from ICY metadata by the Radio
	 *  view. Null while unknown — the MiniPlayer then falls back to the station's
	 *  country · codec · bitrate line. */
	radioStreamTitle: string | null;
	youtubePlaying: boolean;
	mixerPlaying:   boolean;
	musicSelectionLoopActive: boolean;
	musicHasSelectedTracks: boolean;
	activeMusicDeck: 'A' | 'B';
	/** Reactive mirror of the visible feature view (set by +page.svelte). Views
	 *  re-claim the engine transport when this points at them, so the MiniPlayer's
	 *  controls follow the source on screen even when two sources play at once. */
	activeView: ActiveView;

	// --- Per-deck state (for when both decks play simultaneously) ---
	// Each deck pushes its own now-playing metadata so the MiniPlayer
	// shows the correct track/time/progress for whichever deck is active.
	deckAItem:        MediaItem | null;
	deckBItem:        MediaItem | null;
	deckACurrentTime: number;
	deckBCurrentTime: number;
	deckADuration:    number;
	deckBDuration:    number;
	deckABuffering:   boolean;
	deckBBuffering:   boolean;

	// --- Transport fallbacks ---
	// Views register handlers via setPlaybackHandlers()/setSkipHandlers() so the
	// MiniPlayer, MediaSession, and native MediaControls can drive the active
	// source. The bare methods below are last-resort fallbacks used only when no
	// handler is registered; for radio they operate on _streamAudio, otherwise
	// they no-op (no engine-owned audio element exists for music/podcast/mixer).
	pause(): void;
	resume(): void;
	next(): void;
	prev(): void;
	seek(time: number): void;

	// --- Internal Hookups (called by view audio listeners) ---
	updateTime(currentTime: number, duration: number): void;
	/** Full reset: null now-playing state, stop the radio stream, clear all
	 *  playing flags. Use for explicit stop / unmount — NOT for source switches,
	 *  where nulling `item` would tear down the foreground MediaSession service
	 *  and immediately rebuild it, churning that dispatches a pause to the
	 *  just-started source (the Android 'stops immediately' bug). For a source
	 *  switch, use stopStream() (radio audio only, state preserved). */
	clear(): void;
	/** Metadata-only update — sets now-playing info without starting audio. */
	setNowPlaying(item: MediaItem, source: MediaSource): void;

	// ─── Live stream playback (radio) ───
	playStream(url: string, item: MediaItem): void;
	pauseStream(): void;
	resumeStream(): void;
	stopStream(): void;
	setStreamCallbacks(error: (err: MediaError | null) => void, waiting: () => void, playing: () => void, ended?: () => void): void;

	// --- Callbacks for views to override transport behavior ---
	_onPlay: (() => void) | null;
	_onPause: (() => void) | null;
	_onSeek: ((time: number) => void) | null;
	_onNext: (() => void) | null;
	_onPrev: (() => void) | null;
	setPlaybackHandlers(play: (() => void) | null, pause: (() => void) | null, seek: ((time: number) => void) | null): void;
	setSkipHandlers(next: (() => void) | null, prev: (() => void) | null): void;
	/** Re-point the transport at the engine-owned radio stream (see method docs). */
	claimStreamControls(): void;
}>({
	item:        null,
	musicPlayingA:  false,
	musicPlayingB:  false,
	podcastPlaying: false,
	radioPlaying:   false,
	radioStreamTitle: null,
	youtubePlaying: false,
	mixerPlaying:   false,
	musicSelectionLoopActive: false,
	musicHasSelectedTracks: false,
	activeMusicDeck: 'A',
	activeView: 'music:A',
	deckAItem:        null,
	deckBItem:        null,
	deckACurrentTime: 0,
	deckBCurrentTime: 0,
	deckADuration:    0,
	deckBDuration:    0,
	deckABuffering:   false,
	deckBBuffering:   false,
	get isPlaying(): boolean {
		return this.musicPlayingA || this.musicPlayingB || this.podcastPlaying || this.radioPlaying || this.youtubePlaying || this.mixerPlaying;
	},
	/** The source the MiniPlayer should mirror. The visible view's own source wins
	 *  while it is playing (so pausing the deck you watch does not jump away);
	 *  otherwise a non-deck source that owns the primary state and is playing
	 *  (YouTube / podcast / radio); otherwise the first other source that plays;
	 *  otherwise the view's own source (paused). */
	get displayedSource(): 'A' | 'B' | 'youtube' | 'podcast' | 'radio' | null {
		const view = this.activeView;
		const viewSource: 'A' | 'B' | 'youtube' | 'podcast' | 'radio' | null =
			view === 'music:A' ? 'A'
			: view === 'music:B' ? 'B'
			: view === 'music:youtube' ? 'youtube'
			: view === 'podcasts' ? 'podcast'
			: view === 'radio' ? 'radio'
			: null;

		const playing = (source: 'A' | 'B' | 'youtube' | 'podcast' | 'radio'): boolean =>
			source === 'A' ? this.musicPlayingA
			: source === 'B' ? this.musicPlayingB
			: source === 'youtube' ? this.youtubePlaying
			: source === 'podcast' ? this.podcastPlaying
			: this.radioPlaying;

		if (viewSource && playing(viewSource)) return viewSource;

		const primary: 'youtube' | 'podcast' | 'radio' | null =
			this.source === 'youtube' ? 'youtube'
			: this.source === 'podcast' ? 'podcast'
			: this.source === 'radio' ? 'radio'
			: null;
		if (primary && playing(primary)) return primary;

		// A deck view while a deck owns the primary state: keep the view's deck
		// even when paused, so pausing the deck on screen does not jump the
		// MiniPlayer to the other deck.
		if ((viewSource === 'A' || viewSource === 'B') && this.source === 'music') return viewSource;

		// Deck A outranks Deck B here: with both decks playing on a non-music tab,
		// the MiniPlayer shows Deck A.
		for (const source of ['youtube', 'A', 'B', 'podcast', 'radio'] as const) {
			if (source !== viewSource && playing(source)) return source;
		}

		return viewSource;
	},
	currentTime: 0,
	duration:    0,
	source:      null,

	_onPlay: null,
	_onPause: null,
	_onSeek: null,
	_onNext: null,
	_onPrev: null,

	/** Pause the active transport. The registered `_onPause` handler is the source
	 *  currently on screen (which may be Deck B while the radio stays in the
	 *  background), so it takes priority. The engine-owned radio stream is the
	 *  fallback for when no source has claimed the transport. In dev, a missing
	 *  handler for a non-radio source logs a warning so stale wiring surfaces. */
	pause() {
		markUserPaused();
		if (this._onPause) { this._onPause(); return; }
		if (this.source === 'radio' && _streamAudio) {
			_streamAudio.pause();
			this.radioPlaying = false;
			return;
		}
		if (import.meta.env && import.meta.env.DEV) {
			console.warn('[mediaEngine] pause() with no handler for source', this.source);
		}
	},

	/** Resume the active transport, preferring the registered `_onPlay` handler
	 *  (the source on screen) over the engine-owned radio stream fallback. */
	resume() {
		if (this._onPlay) { this._onPlay(); return; }
		if (this.source === 'radio' && _streamAudio) {
			resumeStreamAudio(this);
			return;
		}
		if (import.meta.env && import.meta.env.DEV) {
			console.warn('[mediaEngine] resume() with no handler for source', this.source);
		}
	},

	/** No engine-owned queue — next/prev delegate entirely to the active source's
	 *  registered _onNext/_onPrev. No-op if unset (warns in dev). */
	next() {
		if (this._onNext) { this._onNext(); return; }
		if (import.meta.env && import.meta.env.DEV) {
			console.warn('[mediaEngine] next() with no _onNext handler');
		}
	},

	prev() {
		if (this._onPrev) { this._onPrev(); return; }
		if (import.meta.env && import.meta.env.DEV) {
			console.warn('[mediaEngine] prev() with no _onPrev handler');
		}
	},

	/** Last-resort seek fallback. Radio has no seek (live); other sources need _onSeek. */
	seek(time: number) {
		if (this._onSeek) { this._onSeek(time); return; }
		if (import.meta.env && import.meta.env.DEV && this.source !== 'radio') {
			console.warn('[mediaEngine] seek() with no _onSeek handler for source', this.source);
		}
	},

	updateTime(currentTime: number, duration: number) {
		this.currentTime = currentTime;
		if (duration > 0) this.duration = duration;
	},

	setPlaybackHandlers(play, pause, seek) {
		this._onPlay = play;
		this._onPause = pause;
		this._onSeek = seek;
	},

	setSkipHandlers(next, prev) {
		this._onNext = next;
		this._onPrev = prev;
	},

	/** Metadata-only: update now-playing state without starting audio. */
	setNowPlaying(item: MediaItem, source: MediaSource) {
		this.item = item;
		this.source = source;
		this.currentTime = 0;
		this.duration = item.duration ?? 0;
	},

	clear() {
		markUserPaused();
		cancelStreamReconnect();
		stopStreamAudio();
		this.item = null;
		this.musicPlayingA = false;
		this.musicPlayingB = false;
		this.podcastPlaying = false;
		this.radioPlaying = false;
		this.radioStreamTitle = null;
		this.youtubePlaying = false;
		this.mixerPlaying = false;
		this.currentTime = 0;
		this.duration = 0;
		this.source = null;
		this.deckAItem = null;
		this.deckBItem = null;
		this.deckACurrentTime = 0;
		this.deckBCurrentTime = 0;
		this.deckADuration = 0;
		this.deckBDuration = 0;
		this.deckABuffering = false;
		this.deckBBuffering = false;
	},

	// ─── Live stream playback (radio) ──────────────────────────────────
	/** Begin playing a live stream URL through a dedicated audio element. */
	playStream(url: string, item: MediaItem) {
		// Set playing flag BEFORE claimAudio so isPlaying never transiently
		// drops to false — prevents rapid focus abandon→request on Android.
		this.radioPlaying = true;

		claimAudio('radio');
		// IMPORTANT: set _streamShouldPlay AFTER tearing down the old stream.
		// If the old stream's 'ended' event fires during stopStreamAudio() (which
		// can happen when src is cleared on a live stream), and _streamShouldPlay
		// is already true, the ended handler calls reconnectStream() → schedules
		// playStream() ~1s later → kills the new stream we're about to create,
		// causing the "stops immediately after starting" bug.
		// Route MiniPlayer / web mediaSession / native transport controls to the live
		// stream so pause/resume act on _streamAudio instead of a no-op fallback.
		this.setPlaybackHandlers(
			() => this.resumeStream(),
			() => this.pauseStream(),
			null,
		);
		stopStreamAudio();
		_streamAudio = new Audio();
		_streamAudio.preload = 'none';

		// Only now mark that the user wants playback — after the old stream is
		// fully torn down and can no longer fire spurious 'ended' events.
		_streamShouldPlay = true;

		_streamAudio.addEventListener('play', () => { this.radioPlaying = true; _streamCallbacks.playing?.(); });
		_streamAudio.addEventListener('pause', () => { this.radioPlaying = false; });
		_streamAudio.addEventListener('waiting', () => { _streamCallbacks.waiting?.(); });
		_streamAudio.addEventListener('playing', () => { _streamCallbacks.playing?.(); });
		_streamAudio.addEventListener('error', () => {
			_streamCallbacks.error?.(_streamAudio?.error ?? null);
		});
		_streamAudio.addEventListener('ended', () => {
			// Stream ended unexpectedly (server disconnect / Android resource kill).
			// Only auto-reconnect if the user still wants playback — a deliberate pause
			// can also surface as 'ended' on live streams and must NOT restart audio.
			this.radioPlaying = false;
			_streamCallbacks.ended?.();
			if (_streamShouldPlay) reconnectStream(url, item);
		});

		_streamReconnectUrl = url;
		_streamReconnectItem = item;
		this.item = item;
		this.source = 'radio';
		this.duration = 0;

		// NOTE: Cross-origin streams (radio) CANNOT be processed by the Web Audio
		// API — the browser outputs SILENCE for tainted cross-origin media unless
		// the server sends CORS headers. So we play streams DIRECTLY (no EQ).
		_streamAudio.src = url;
		safeStreamPlay(this);
	},

	/** Pause the live stream without tearing down the audio element. */
	pauseStream() {
		// User intent = paused: cancel any pending reconnect so the stream stays stopped.
		markUserPaused();
		_streamShouldPlay = false;
		cancelStreamReconnect();
		if (_streamAudio) {
			_streamAudio.pause();
			this.radioPlaying = false;
		}
	},

	/** Resume the live stream if paused. */
	resumeStream() {
		if (_streamAudio && this.source === 'radio') {
			resumeStreamAudio(this);
		}
	},

	/** Re-point the MiniPlayer / MediaSession transport at the radio stream.
	 *  `playStream` sets these handlers once; another source that later claimed the
	 *  transport (Deck B can mix with radio) is undone by calling this when the
	 *  radio view becomes visible again. */
	claimStreamControls() {
		if (this.source === 'radio') {
			this.setPlaybackHandlers(
				() => this.resumeStream(),
				() => this.pauseStream(),
				null,
			);
		}
	},

	/** Stop the live stream's audio without resetting now-playing state.
	 *  Safe to call during a source switch: the radioPlaying flag is cleared by
	 *  the stream's 'pause' event, and `item`/`source` are left untouched so the
	 *  incoming source's setNowPlaying() simply overwrites them — no
	 *  MediaControls.clear() blip, no foreground-service teardown/rebuild. */
	stopStream() {
		_streamShouldPlay = false;
		cancelStreamReconnect();
		stopStreamAudio();
		// The station is no longer playing, so the song it was playing is not
		// current information any more.
		this.radioStreamTitle = null;
	},

	setStreamCallbacks(
		error: (err: MediaError | null) => void,
		waiting: () => void,
		playing: () => void,
		ended?: () => void
	) {
		_streamCallbacks = { error, waiting, playing, ended: ended ?? null };
	},
});

// ─────────────────────────────────────────────────────────────────────────────
// Radio live-stream internals
// ─────────────────────────────────────────────────────────────────────────────
let _streamAudio: HTMLAudioElement | null = null;
/** User intent: true while the listener wants the stream playing. Gates auto-reconnect
 *  so a deliberate pause/stop is never undone by the reconnect-on-drop logic. */
let _streamShouldPlay = false;
let _streamReconnectUrl: string | null = null;
let _streamReconnectItem: MediaItem | null = null;
let _streamReconnectTimer: number | null = null;
let _streamReconnectAttempts = 0;
const STREAM_MAX_RECONNECT_ATTEMPTS = 8;

/** Stream lifecycle callbacks registered by RadioView (collapses the former
 *  _streamError/_streamWaiting/_streamPlaying/_streamEnded fields into one object). */
interface StreamCallbacks {
	error:   ((err: MediaError | null) => void) | null;
	waiting: (() => void) | null;
	playing: (() => void) | null;
	ended:   (() => void) | null;
}
let _streamCallbacks: StreamCallbacks = { error: null, waiting: null, playing: null, ended: null };

function cancelStreamReconnect() {
	_streamReconnectAttempts = 0;
	if (_streamReconnectTimer != null) {
		clearTimeout(_streamReconnectTimer);
		_streamReconnectTimer = null;
	}
}

function reconnectStream(url: string, item: MediaItem) {
	cancelStreamReconnect();
	if (_streamReconnectAttempts >= STREAM_MAX_RECONNECT_ATTEMPTS) {
		addToast({ message: 'Radio stream lost. Tap play to reconnect.', type: 'warning', autoDismissMs: 0 });
		return;
	}
	_streamReconnectAttempts++;
	const delay = Math.min(1000 * Math.pow(2, _streamReconnectAttempts - 1), 16000);
	_streamReconnectTimer = window.setTimeout(() => {
		if (_streamShouldPlay && mediaEngine.source === 'radio' && !mediaEngine.isPlaying) {
			mediaEngine.playStream(url, item);
		}
	}, delay);
}

function stopStreamAudio() {
	if (_streamAudio) {
		_streamAudio.pause();
		_streamAudio.src = '';
		_streamAudio.load();
		_streamAudio = null;
	}
}

/** Retry _streamAudio.play() on AbortError — Android WebView can abort
 *  when setting a new remote src and calling play() too quickly. */
function safeStreamPlay(engine: typeof mediaEngine) {
	const tryPlay = (attempt: number) => {
		_streamAudio!.play().catch((err: Error) => {
			if (err?.name === 'AbortError' && attempt < 3) {
				setTimeout(() => tryPlay(attempt + 1), 150);
			} else if (err?.name !== 'AbortError') {
				engine.radioPlaying = false;
			}
		});
	};
	tryPlay(0);
}

/** Shared resume logic for the live stream (used by resume() and resumeStream()). */
function resumeStreamAudio(engine: typeof mediaEngine) {
	_streamShouldPlay = true;
	safeStreamPlay(engine);
	engine.radioPlaying = true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Browser Media Session Integration
// ─────────────────────────────────────────────────────────────────────────────

/** Now-playing "album" label per source, surfaced in the lock-screen/notification UI. */
const ALBUM_BY_SOURCE: Partial<Record<MediaSource, string>> = {
	podcast: 'Podcasts',
	youtube: 'YouTube',
};
if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
	$effect.root(() => {
		$effect(() => {
			const item = mediaEngine.item;
			if (!item) {
				navigator.mediaSession.metadata = null;
				return;
			}
			navigator.mediaSession.metadata = new MediaMetadata({
				title:  item.title,
				artist: item.subtitle,
				album:  ALBUM_BY_SOURCE[item.source] ?? 'Music',
				artwork: item.artworkUrl
					? [{ src: item.artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
					: []
			});
		});

		$effect(() => {
			navigator.mediaSession.playbackState = mediaEngine.isPlaying ? 'playing' : 'paused';
		});

		$effect(() => {
			const duration    = mediaEngine.duration;
			const currentTime = mediaEngine.currentTime;
			if (duration > 0 && isFinite(currentTime)) {
				navigator.mediaSession.setPositionState({
					duration:     duration,
					position:     Math.min(currentTime, duration),
					playbackRate: 1,
				});
			}
		});

		// MediaSession action handlers — set once at init. The closures read
		// mediaEngine._onPlay / _onPause / etc. at invocation time (not capture
		// time), so they always dispatch to the latest registered handlers.
		// Using untrack() avoids re-subscribing when a view changes handlers.
		navigator.mediaSession.setActionHandler('play', () => {
			untrack(() => mediaEngine._onPlay)?.() ?? mediaEngine.resume();
		});
		navigator.mediaSession.setActionHandler('pause', () => {
			untrack(() => mediaEngine._onPause)?.() ?? mediaEngine.pause();
		});
		navigator.mediaSession.setActionHandler('stop', () => {
			untrack(() => mediaEngine._onPause)?.() ?? mediaEngine.pause();
		});
		navigator.mediaSession.setActionHandler('nexttrack', () => {
			untrack(() => mediaEngine._onNext)?.() ?? mediaEngine.next();
		});
		navigator.mediaSession.setActionHandler('previoustrack', () => {
			untrack(() => mediaEngine._onPrev)?.() ?? mediaEngine.prev();
		});
		navigator.mediaSession.setActionHandler('seekto', (d) => {
			if (d.seekTime == null) return;
			untrack(() => mediaEngine._onSeek)?.(d.seekTime) ?? mediaEngine.seek(d.seekTime);
		});
		navigator.mediaSession.setActionHandler('seekforward', (d) => {
			const nextTime = untrack(() => mediaEngine.currentTime) + (d.seekOffset ?? 30);
			untrack(() => mediaEngine._onSeek)?.(nextTime) ?? mediaEngine.seek(nextTime);
		});
		navigator.mediaSession.setActionHandler('seekbackward', (d) => {
			const nextTime = untrack(() => mediaEngine.currentTime) - (d.seekOffset ?? 10);
			untrack(() => mediaEngine._onSeek)?.(nextTime) ?? mediaEngine.seek(nextTime);
		});
	});
}

// ─────────────────────────────────────────────────────────────────────────────
// WakeLock (web only) — keep the screen/CPU awake while playing in a browser.
// On Android native, MediaPlaybackService already holds a PARTIAL_WAKE_LOCK
// (the correct type for background audio), so this JS 'screen' wakelock is
// redundant there and just adds churn on the play/pause hot path.
// ─────────────────────────────────────────────────────────────────────────────
let _wakeLock: WakeLockSentinel | null = null;
let _wakelockReleaseTimer: number | null = null;

async function acquireWakeLock() {
	if (Capacitor.isNativePlatform()) return;     // native service holds PARTIAL_WAKE_LOCK
	if (!('wakeLock' in navigator)) return;
	try {
		_wakeLock = await navigator.wakeLock.request('screen');
		_wakeLock.addEventListener('release', () => {
			// Re-acquire if still playing
			if (mediaEngine.isPlaying && _wakelockReleaseTimer == null) {
				_wakelockReleaseTimer = window.setTimeout(() => {
					_wakelockReleaseTimer = null;
					void acquireWakeLock();
				}, 200);
			}
		});
	} catch {
		// WakeLock may be denied by browser policy
	}
}

async function releaseWakeLock() {
	if (Capacitor.isNativePlatform()) return;
	if (_wakelockReleaseTimer != null) {
		clearTimeout(_wakelockReleaseTimer);
		_wakelockReleaseTimer = null;
	}
	if (_wakeLock) {
		try { await _wakeLock.release(); } catch { /* already released */ }
		_wakeLock = null;
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Capacitor Native Media Controls Integration
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Gate for the native MediaControls bridge calls. False at module import, so the
 * four bridge-reaching `$effect`s below skip their bridge call until
 * `+page.svelte` calls `initMediaEngine()` from `onMount` — after first paint.
 *
 * The read is reactive: flipping the flag re-runs each gated `$effect`, which
 * then subscribes to the engine fields it needs. Registration that does not touch
 * the bridge (the `document` pause/resume listeners and the `_userWantsPlayback`
 * latch) stays at import, so it is armed before any mount happens.
 */
let nativeControlsReady = $state(false);

/**
 * Allow the native MediaControls bridge effects to run. Idempotent: assigning the
 * same value does not re-notify (Svelte's source equality is `===`). On web the
 * native effect root is never created, so calling this is a no-op.
 */
export function initMediaEngine(): void {
	nativeControlsReady = true;
}

if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
	$effect.root(() => {
		let mediaActionHandle: Promise<{ remove: () => Promise<void> }> | null = null;
		let backgroundResumeTimer: number | null = null;
		let backgroundResumeArmed = false;
		let backgroundResumeAttempts = 0;
		let backgroundWatchdog: number | null = null;
		let backgroundUserPaused = false;

		const clearBackgroundResume = () => {
			backgroundResumeArmed = false;
			backgroundResumeAttempts = 0;
			backgroundUserPaused = false;
			if (backgroundResumeTimer != null) {
				window.clearTimeout(backgroundResumeTimer);
				backgroundResumeTimer = null;
			}
			if (backgroundWatchdog != null) {
				window.clearInterval(backgroundWatchdog);
				backgroundWatchdog = null;
			}
		};

		const tryResumeAfterBackgroundPause = () => {
			backgroundResumeTimer = null;
			if (!backgroundResumeArmed || mediaEngine.item == null) return;
			if (backgroundUserPaused || !_userWantsPlayback) {
				clearBackgroundResume();
				return;
			}
			if (mediaEngine.isPlaying) {
				// Still playing — keep the watchdog armed so a LATER OS-initiated
				// pause (screen lock + Doze / bedtime mode / OEM battery optimisation)
				// is still auto-resumed. Clearing here left a gap where a pause
				// arriving after this 180ms check was never recovered.
				return;
			}

			logBackground(
				'[mediaEngine] background resume attempt',
				backgroundResumeAttempts + 1,
				'(isPlaying=false, userWantsPlayback=true)'
			);
			mediaEngine._onPlay?.() ?? mediaEngine.resume();
			backgroundResumeAttempts += 1;
			if (backgroundResumeAttempts < 4) {
				backgroundResumeTimer = window.setTimeout(tryResumeAfterBackgroundPause, 250);
			}
		};

		const armBackgroundResume = () => {
			backgroundResumeArmed = true;
			backgroundResumeAttempts = 0;
			if (backgroundResumeTimer != null) {
				window.clearTimeout(backgroundResumeTimer);
			}
			backgroundResumeTimer = window.setTimeout(tryResumeAfterBackgroundPause, 180);

			// Long-running watchdog: checks every 5s while the app is backgrounded
			// so local-file / progressive playback (MP3, podcast) recovers from an
			// OS-initiated pause that arrives at any time — not just within the
			// first 180ms / 250ms×3 window.
			if (backgroundWatchdog == null) {
				backgroundWatchdog = window.setInterval(() => {
					if (!backgroundResumeArmed) {
						clearBackgroundResume();
						return;
					}
					if (backgroundUserPaused || !_userWantsPlayback) {
						clearBackgroundResume();
						return;
					}
					if (mediaEngine.item != null && !mediaEngine.isPlaying) {
						logBackground('[mediaEngine] background watchdog: resuming playback');
						mediaEngine._onPlay?.() ?? mediaEngine.resume();
					}
				}, 5000);
			}
		};

		// Latch "the user wants playback" whenever anything is playing. Cleared only
		// by markUserPaused() (deliberate pause) — never by an OS-initiated element
		// pause, which is what the recovery below has to undo. See _userWantsPlayback.
		$effect(() => {
			if (mediaEngine.isPlaying) _userWantsPlayback = true;
		});

		const handleDocumentPause = () => {
			if (Capacitor.getPlatform() !== 'android') return;
			// Arm on intent, not on the instantaneous isPlaying: the WebView pauses the
			// <audio> element as part of this same lock/screen-off transition and that
			// pause can reach JS before this event does. Gating on isPlaying then saw
			// "not playing" here, cleared the recovery, and playback stayed dead.
			if (mediaEngine.item == null || (!mediaEngine.isPlaying && !_userWantsPlayback)) {
				logBackground(
					'[mediaEngine] document pause: not arming background resume',
					'(item:', mediaEngine.item != null, 'isPlaying:', mediaEngine.isPlaying,
					'userWantsPlayback:', _userWantsPlayback, ')'
				);
				clearBackgroundResume();
				return;
			}
			logBackground(
				'[mediaEngine] document pause: arming background resume',
				'(isPlaying:', mediaEngine.isPlaying, 'userWantsPlayback:', _userWantsPlayback, ')'
			);
			armBackgroundResume();
		};

		const handleDocumentResume = () => {
			if (backgroundResumeArmed && !backgroundUserPaused && mediaEngine.item != null && !mediaEngine.isPlaying) {
				mediaEngine._onPlay?.() ?? mediaEngine.resume();
			}
			clearBackgroundResume();
		};

		document.addEventListener('pause', handleDocumentPause);
		document.addEventListener('resume', handleDocumentResume);

		$effect(() => {
			if (!nativeControlsReady) return;
			mediaActionHandle = MediaControls.addListener('mediaAction', (event) => {
				switch (event.action) {
					case 'play':
						backgroundUserPaused = false;
						untrack(() => mediaEngine._onPlay)?.() ?? mediaEngine.resume();
						// If still backgrounded (lock-screen play), re-arm the watchdog so a
						// subsequent OS auto-pause is recovered too.
						if (document.visibilityState === 'hidden' && mediaEngine.item != null) {
							armBackgroundResume();
						}
						break;
					case 'pause':
						backgroundUserPaused = true;
						markUserPaused();
						untrack(() => mediaEngine._onPause)?.() ?? mediaEngine.pause();
						break;
					case 'nexttrack':     untrack(() => mediaEngine._onNext)?.() ?? mediaEngine.next();    break;
					case 'previoustrack': untrack(() => mediaEngine._onPrev)?.() ?? mediaEngine.prev();    break;
					case 'seekto':
						if (event.positionSec != null) {
							untrack(() => mediaEngine._onSeek)?.(event.positionSec) ?? mediaEngine.seek(event.positionSec!);
						}
						break;
				}
			});
			return () => {
				if (mediaActionHandle) {
					void mediaActionHandle.then((h) => h.remove());
				}
			};
		});

		$effect(() => {
			if (!nativeControlsReady) return;
			const item = mediaEngine.item;
			// A source can be audibly playing while the global `item` is null — e.g.
			// a deck that isn't the "active" deck, or the music tab not focused.
			// item is only maintained for the active-deck + music-tab + no-other-source
			// state. Clearing the native foreground service whenever item is null would
			// drop foreground protection in those states, making the process killable
			// when the screen is locked. Only tear down (stopForeground) when NOTHING
			// is actually playing.
			const anyPlaying = mediaEngine.musicPlayingA || mediaEngine.musicPlayingB
				|| mediaEngine.podcastPlaying || mediaEngine.radioPlaying || mediaEngine.mixerPlaying;
			if (!item) {
				if (!anyPlaying) {
					void MediaControls.clear().catch(() => {});
				}
				return;
			}
			void MediaControls.updateNowPlaying({
				title: item.title,
				artist: item.subtitle,
				album: item.album || (item.source === 'podcast' ? 'Podcasts' : 'Music'),
				durationSec: item.duration ?? 0,
			}).catch(() => {});
		});

		$effect(() => {
			if (!nativeControlsReady) return;
			// Transport availability is driven entirely by the active source's
			// registered _onNext/_onPrev handlers (the engine owns no queue).
			void MediaControls.setTransportAvailability({
				hasNext: mediaEngine._onNext !== null,
				hasPrevious: mediaEngine._onPrev !== null,
			}).catch(() => {});
		});

		// Push native playback state on TRANSITIONS only (isPlaying / duration /
		// item / source change), NOT on every mediaEngine.currentTime tick. The
		// native MediaSession extrapolates position from setState(STATE_PLAYING,
		// positionMs, 1f) on its own, so a per-tick push is unnecessary — and it is
		// actively harmful: every push runs updateServiceInternal() →
		// requestAudioFocus(). MP3/Podcast drive mediaEngine.currentTime at ~4Hz via
		// updateTime, so a reactive dep on currentTime would re-request native
		// AUDIOFOCUS_GAIN 4×/sec, which Android answers with a transient focus loss
		// to the WebView <audio> element's own focus holder, AUTO-PAUSING it 2-3s
		// after play (the Android "stops shortly after play" bug, MP3/Podcast only;
		// radio has no updateTime churn and the mixer never sets `item`, so both were
		// immune). Position is snapshotted via untrack() so reading it does NOT make
		// it a reactive dependency.
		$effect(() => {
			if (!nativeControlsReady) return;
			const isPlaying  = mediaEngine.isPlaying;
			const durationSec = mediaEngine.duration;
			const item        = mediaEngine.item;     // track-change dep
			mediaEngine.source;                        // source-change dep (defensive)
			const positionSec = untrack(() => mediaEngine.currentTime);

			void MediaControls.updatePlaybackState({
				isPlaying,
				positionSec,
				durationSec,
			}).catch(() => {});

			if (!isPlaying || item == null) return;
			// While a track plays, slowly re-sync the native session position (every
			// 3s) so the lock-screen / Android Auto seek bar stays accurate and
			// corrects drift after a user seek. This uses updatePosition(), which
			// re-asserts the current PlaybackState and skips the metadata, audio-focus
			// and notification rebuild that updatePlaybackState() does: the
			// notification has no position bar, so re-posting it every 3s was churn,
			// and it re-requested audio focus before that request became
			// transition-guarded (see MediaPlaybackService.requestAudioFocus).
			const timer = window.setInterval(() => {
				void MediaControls.updatePosition({
					positionSec: mediaEngine.currentTime,
				}).catch(() => {});
			}, 3000);
			return () => window.clearInterval(timer);
		});

		// WakeLock: acquire when playing, release when paused
		$effect(() => {
			if (mediaEngine.isPlaying) {
				void acquireWakeLock();
			} else {
				void releaseWakeLock();
			}
		});

		return () => {
			clearBackgroundResume();
			cancelStreamReconnect();
			void releaseWakeLock();
			document.removeEventListener('pause', handleDocumentPause);
			document.removeEventListener('resume', handleDocumentResume);
		};
	});
}
