/**
 * Podcast offline buttons — permanent Playwright coverage for the two offline
 * controls in PodcastView.svelte: the per-episode store/remove button and the
 * per-podcast "remove all offline episodes" tile button.
 *
 * On the web the Capacitor Filesystem plugin fetches the episode audio URL and
 * stores the bytes in IndexedDB; playback reads them back as an object URL.
 * Every request is intercepted: the feed refresh and the episode audio never
 * touch the real network.
 */
import { test, expect, type Page } from '@playwright/test';
import { goToTab, waitForHydration } from './helpers';

const PODCAST_TITLE = 'Offline Test Podcast';
const EPISODE_TITLE = 'Episode One';
const EPISODE_ID = '1001:guid-ep-1';
const FEED_URL = 'https://feed.example.test/feed.xml';
// Same-origin path: the app's CSP connect-src allows 'self' and the preview
// server never sees the request because page.route intercepts it.
const AUDIO_URL = '/ep1.mp3';
const AUDIO_BYTES = Buffer.from('fake-mp3-bytes-for-offline-test');

const SEED_PODCAST_DATA = {
	podcasts: [
		{
			id: 1,
			itunesId: 1001,
			title: PODCAST_TITLE,
			author: 'Test Author',
			category: 'Technology',
			artworkUrl: '',
			feedUrl: FEED_URL,
			subscribed: true,
			episodesLoaded: true,
			episodes: [
				{
					id: EPISODE_ID,
					title: EPISODE_TITLE,
					description: 'A deterministic test episode.',
					duration: 60,
					publishedAt: '2026-01-01T00:00:00.000Z',
					played: false,
					progress: 0,
					positionSec: 0,
					audioUrl: AUDIO_URL,
				},
			],
		},
	],
	nextId: 2,
	lastEpisodeId: '',
	lastPodcastId: -1,
	lastPositionSec: 0,
};

const FEED_RESPONSE = {
	status: 'ok',
	feed: { title: PODCAST_TITLE, image: '' },
	items: [
		{
			title: EPISODE_TITLE,
			guid: 'guid-ep-1',
			pubDate: '2026-01-01T00:00:00.000Z',
			description: 'A deterministic test episode.',
			itunes_duration: '1:00',
			enclosure: { link: AUDIO_URL, length: AUDIO_BYTES.length },
		},
	],
	hasMore: false,
};

interface OfflineRoutes {
	audioRequested: Promise<void>;
	releaseAudio: () => void;
}

/**
 * Seed the subscribed podcast into localStorage before the app boots and
 * intercept the feed refresh plus the episode audio. When `holdFirstAudio` is
 * true, the first audio request waits on `releaseAudio` until the test lets it
 * through, so the downloading state is observable.
 */
async function seedAndRoute(page: Page, opts: { holdFirstAudio?: boolean } = {}): Promise<OfflineRoutes> {
	let hold = opts.holdFirstAudio ?? false;
	let releaseGate!: () => void;
	const gate = new Promise<void>((resolve) => {
		releaseGate = resolve;
	});
	let noteFirstRequest!: () => void;
	const audioRequested = new Promise<void>((resolve) => {
		noteFirstRequest = resolve;
	});
	let audioRequests = 0;

	await page.route('**/api/podcast/feed**', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(FEED_RESPONSE),
		}),
	);

	await page.route('**/ep1.mp3', async (route) => {
		audioRequests += 1;
		if (audioRequests === 1) noteFirstRequest();
		if (hold) await gate;
		await route.fulfill({
			status: 200,
			headers: {
				'Access-Control-Allow-Origin': '*',
				'Content-Type': 'audio/mpeg',
			},
			body: AUDIO_BYTES,
		});
	});

	await page.addInitScript((data) => {
		localStorage.setItem('podcast-data', JSON.stringify(data.podcastData));
		localStorage.setItem('podcast-settings', JSON.stringify({ defaultTab: 'subscribed' }));
	}, { podcastData: SEED_PODCAST_DATA });

	return {
		audioRequested,
		releaseAudio: () => {
			hold = false;
			releaseGate();
		},
	};
}

/** Open the seeded podcast's episode list from the Podcasts tab. */
async function openSeededPodcast(page: Page): Promise<void> {
	await page.goto('/');
	await waitForHydration(page);
	await goToTab(page, 'Podcasts');
	await page.getByText(PODCAST_TITLE, { exact: true }).click();
	await expect(page.getByRole('button', { name: `Store ${EPISODE_TITLE} offline`, exact: true })).toBeVisible();
}

/** The visible back button in the episode-list header (icon-only, no label). */
function backButton(page: Page) {
	return page.locator('button:has(svg.lucide-chevron-left):visible');
}

/** Episode ids currently stored in the offline IndexedDB index. */
async function offlineEpisodeIds(page: Page): Promise<string[]> {
	return page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const req = indexedDB.open('music-app-podcast-offline', 1);
			req.onupgradeneeded = () => {
				if (!req.result.objectStoreNames.contains('episodes')) {
					req.result.createObjectStore('episodes');
				}
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => reject(req.error);
		});
		try {
			if (!db.objectStoreNames.contains('episodes')) return [];
			const entries = await new Promise<Array<{ episodeId: string }>>((resolve, reject) => {
				const req = db.transaction('episodes', 'readonly').objectStore('episodes').getAll();
				req.onsuccess = () => resolve(req.result as Array<{ episodeId: string }>);
				req.onerror = () => reject(req.error);
			});
			return entries.map((entry) => entry.episodeId);
		} finally {
			db.close();
		}
	});
}

/** Playback cursor fields the row click / play path would write. */
async function storedLastPlayed(page: Page): Promise<{ lastEpisodeId: string | null; lastPodcastId: number | null }> {
	return page.evaluate(() => {
		const raw = localStorage.getItem('podcast-data');
		if (!raw) return { lastEpisodeId: null, lastPodcastId: null };
		const parsed = JSON.parse(raw) as { lastEpisodeId?: string; lastPodcastId?: number };
		return {
			lastEpisodeId: parsed.lastEpisodeId ?? null,
			lastPodcastId: parsed.lastPodcastId ?? null,
		};
	});
}

function miniPlayer(page: Page) {
	return page.locator('[aria-label^="Mini player"]');
}

test.describe('Podcast offline buttons', () => {
	test('store, downloading hold, and tile remove-all without starting playback', async ({ page }) => {
		const routes = await seedAndRoute(page, { holdFirstAudio: true });

		await page.goto('/');
		await waitForHydration(page);
		await goToTab(page, 'Podcasts');

		// 1. Seeded, nothing offline yet: no tile remove-all button on the
		// subscribed row.
		await expect(page.getByText(PODCAST_TITLE, { exact: true })).toBeVisible();
		await expect(
			page.getByRole('button', { name: `Remove all offline episodes of ${PODCAST_TITLE}`, exact: true }),
		).toHaveCount(0);

		await page.getByText(PODCAST_TITLE, { exact: true }).click();
		const storeButton = page.getByRole('button', { name: `Store ${EPISODE_TITLE} offline`, exact: true });
		await expect(storeButton).toBeVisible();
		await expect(storeButton).toBeEnabled();

		// 2 + 3. Start the download; the route stays open while we inspect the
		// downloading state. The store click must not bubble to the row and start
		// playback.
		await storeButton.click();
		await routes.audioRequested;

		const downloadingButton = page.getByRole('button', {
			name: `Store ${EPISODE_TITLE} offline`,
			exact: true,
		});
		await expect(downloadingButton).toBeDisabled();
		await expect(downloadingButton).toHaveAccessibleName(`Store ${EPISODE_TITLE} offline`);
		await expect(downloadingButton.locator('svg.animate-spin')).toBeVisible();
		await expect(miniPlayer(page)).toHaveCount(0);

		// Release the download and let it settle into the offline state.
		routes.releaseAudio();
		const removeButton = page.getByRole('button', {
			name: `Remove offline copy of ${EPISODE_TITLE}`,
			exact: true,
		});
		await expect(removeButton).toBeVisible();
		await expect(removeButton).toBeEnabled();

		// The row play path did not fire: no MiniPlayer and no persisted
		// last-played pointer.
		await expect(miniPlayer(page)).toHaveCount(0);
		await expect.poll(() => storedLastPlayed(page)).toEqual({
			lastEpisodeId: '',
			lastPodcastId: -1,
		});
		await expect.poll(() => offlineEpisodeIds(page)).toEqual([EPISODE_ID]);

		// 2 (continued). The tile remove-all button now appears on the podcast row.
		await backButton(page).click();
		const removeAllButton = page.getByRole('button', {
			name: `Remove all offline episodes of ${PODCAST_TITLE}`,
			exact: true,
		});
		await expect(removeAllButton).toBeVisible();

		// 4. Tile remove-all: button disappears, row returns to Store, the stored
		// IndexedDB entry is gone.
		await removeAllButton.click();
		await expect(
			page.getByRole('button', { name: `Remove all offline episodes of ${PODCAST_TITLE}`, exact: true }),
		).toHaveCount(0);
		await expect.poll(() => offlineEpisodeIds(page)).toEqual([]);

		await page.getByText(PODCAST_TITLE, { exact: true }).click();
		await expect(
			page.getByRole('button', { name: `Store ${EPISODE_TITLE} offline`, exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole('button', { name: `Remove offline copy of ${EPISODE_TITLE}`, exact: true }),
		).toHaveCount(0);
	});

	test('row toggle removes the copy and hides the tile remove-all button', async ({ page }) => {
		await seedAndRoute(page);

		await openSeededPodcast(page);

		// Download again, then confirm the tile remove-all button shows up.
		await page.getByRole('button', { name: `Store ${EPISODE_TITLE} offline`, exact: true }).click();
		await expect(
			page.getByRole('button', { name: `Remove offline copy of ${EPISODE_TITLE}`, exact: true }),
		).toBeVisible();
		await expect.poll(() => offlineEpisodeIds(page)).toEqual([EPISODE_ID]);

		await backButton(page).click();
		await expect(
			page.getByRole('button', { name: `Remove all offline episodes of ${PODCAST_TITLE}`, exact: true }),
		).toBeVisible();

		// 5. Reopen and click the row toggle: the copy is removed and the tile
		// button disappears again.
		await page.getByText(PODCAST_TITLE, { exact: true }).click();
		await page.getByRole('button', { name: `Remove offline copy of ${EPISODE_TITLE}`, exact: true }).click();
		await expect(
			page.getByRole('button', { name: `Store ${EPISODE_TITLE} offline`, exact: true }),
		).toBeVisible();
		await expect.poll(() => offlineEpisodeIds(page)).toEqual([]);
		await expect(miniPlayer(page)).toHaveCount(0);

		await backButton(page).click();
		await expect(
			page.getByRole('button', { name: `Remove all offline episodes of ${PODCAST_TITLE}`, exact: true }),
		).toHaveCount(0);
	});
});
