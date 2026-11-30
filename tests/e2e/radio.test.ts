/**
 * The media controls must name the song a radio station is playing, not just the
 * station.
 *
 * Radio stations publish the current track as ICY metadata inside the stream
 * bytes, which the browser's `<audio>` element hides. The Radio view polls
 * /api/radio/now-playing for it, so both the endpoint and the stream are answered
 * from routes here: the endpoint because a live station's title changes, and the
 * stream because the featured BBC station would otherwise need live network.
 */
import { test, expect, type Page } from '@playwright/test';
import { goToTab } from './helpers';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const SILENCE_30S_MP3 = path.join(FIXTURES_DIR, 'silence-30s.mp3');

function miniPlayer(page: Page) {
	return page.locator('[aria-label^="Mini player"]');
}

/** Answer every featured station's stream from the local fixture and open the
 *  Radio search tab. */
async function openFeaturedStations(page: Page) {
	await page.route('https://stream.live.vc.bbcmedia.co.uk/**', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'audio/mpeg',
			body: fs.readFileSync(SILENCE_30S_MP3),
		})
	);
	await page.goto('/');
	await goToTab(page, 'Radio');
	await page.getByRole('button', { name: 'Search', exact: true }).first().click();
	await expect(page.getByText('Featured Stations')).toBeVisible();
}

async function playFeatured(page: Page, name: string) {
	await page.locator('button').filter({ hasText: name }).first().click();
	await expect(miniPlayer(page)).toContainText(name, { timeout: 10_000 });
}

/** Open the Radio tab and start one featured station. */
async function startFeaturedStation(page: Page, name = 'BBC Radio 4') {
	await openFeaturedStations(page);
	await playFeatured(page, name);
}

function historyRows(page: Page) {
	return page.locator('.radio-history-list > li');
}

test.describe('Radio now playing', () => {
	test('the media controls show the song under the station name', async ({ page }) => {
		await page.route('**/api/radio/now-playing**', (route) =>
			route.fulfill({ json: { title: 'Sine - The Orient Sun' } })
		);

		await startFeaturedStation(page);
		await expect(miniPlayer(page)).toContainText('Sine - The Orient Sun', { timeout: 10_000 });
	});

	test('a station without title metadata keeps its country and codec line', async ({ page }) => {
		await page.route('**/api/radio/now-playing**', (route) => route.fulfill({ json: { title: null } }));

		await startFeaturedStation(page);
		const mini = miniPlayer(page);
		await expect(mini).toContainText('UK · MP3', { timeout: 10_000 });
		await expect(mini).not.toContainText('Sine');
	});

	test('switching stations drops the previous song', async ({ page }) => {
		// Claim the song only for the first station; the second one publishes none,
		// so a title that survives the switch would be a stale value left behind.
		// The second answer is delayed so the old title has time to disappear before
		// it could be replaced by the response.
		await page.route('**/api/radio/now-playing**', async (route) => {
			if (route.request().url().includes('bbc_radio_fourfm')) {
				return route.fulfill({ json: { title: 'Sine - The Orient Sun' } });
			}
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			return route.fulfill({ json: { title: null } });
		});

		await startFeaturedStation(page);
		const mini = miniPlayer(page);
		await expect(mini).toContainText('Sine - The Orient Sun', { timeout: 10_000 });

		await page.locator('button').filter({ hasText: 'BBC Radio 2' }).first().click();
		await expect(mini).toContainText('BBC Radio 2', { timeout: 10_000 });
		await expect(mini).not.toContainText('Sine - The Orient Sun');
		await expect(mini).toContainText('UK · MP3', { timeout: 10_000 });
	});
});

/**
 * The History tab: the stations you started, newest first, one row per station.
 * The tap is what records a play, so a station enters history even when the
 * stream itself is answered from a fixture.
 */
test.describe('Radio history', () => {
	test('a played station lands in History, newest first', async ({ page }) => {
		await startFeaturedStation(page);
		await playFeatured(page, 'BBC Radio 2');

		await page.getByRole('button', { name: /History/ }).first().click();
		const rows = historyRows(page);
		await expect(rows).toHaveCount(2);
		await expect(rows.nth(0)).toContainText('BBC Radio 2');
		await expect(rows.nth(1)).toContainText('BBC Radio 4');
		await expect(rows.nth(0)).toContainText('played · just now');
	});

	test('replaying a station moves it to the top and counts the play', async ({ page }) => {
		await startFeaturedStation(page);
		await playFeatured(page, 'BBC Radio 2');

		await page.getByRole('button', { name: /History/ }).first().click();
		const rows = historyRows(page);
		await expect(rows).toHaveCount(2);

		// Tap the older row (BBC Radio 4) instead of the newer one.
		await rows.nth(1).locator('button').filter({ hasText: 'BBC Radio 4' }).click();
		await expect(rows).toHaveCount(2);
		await expect(rows.nth(0)).toContainText('BBC Radio 4');
		await expect(rows.nth(0)).toContainText('played 2×');
	});

	test('a row can be removed, and the whole list cleared after a confirm', async ({ page }) => {
		await startFeaturedStation(page);
		await page.getByRole('button', { name: /History/ }).first().click();
		const rows = historyRows(page);
		await expect(rows).toHaveCount(1);

		await page.getByRole('button', { name: 'Remove BBC Radio 4 from history' }).click();
		await expect(rows).toHaveCount(0);
		await expect(page.getByText('Nothing played yet.')).toBeVisible();

		// Two more plays, then clear the list through the sticky confirmation.
		await page.getByRole('button', { name: 'Search', exact: true }).first().click();
		await playFeatured(page, 'BBC Radio 1');
		await playFeatured(page, 'BBC Radio 3');
		await page.getByRole('button', { name: /History/ }).first().click();
		await expect(rows).toHaveCount(2);

		await page.getByRole('button', { name: 'Clear', exact: true }).click();
		const confirm = page.getByRole('alert').getByRole('button', { name: 'Clear' });
		await expect(confirm).toBeVisible();
		await confirm.click();
		await expect(rows).toHaveCount(0);
		await expect(page.getByText('Nothing played yet.')).toBeVisible();
	});

	test('history survives a reload', async ({ page }) => {
		await startFeaturedStation(page);
		await page.reload();
		await goToTab(page, 'Radio');
		await page.getByRole('button', { name: /History/ }).first().click();
		await expect(historyRows(page)).toHaveCount(1);
		await expect(historyRows(page).nth(0)).toContainText('BBC Radio 4');
	});

	test('a corrupt stored history does not break the view or playback', async ({ page }) => {
		// An interrupted write leaves anything under `history`. Writing it before
		// the app loads is the only way to exercise the load-time repair; without
		// it the Radio view throws on render and a station tap throws first.
		await page.addInitScript(() => {
			localStorage.setItem('radio-data', JSON.stringify({ favorites: [], history: null }));
		});

		await startFeaturedStation(page);
		await page.getByRole('button', { name: /History/ }).first().click();
		const rows = historyRows(page);
		await expect(rows).toHaveCount(1);
		await expect(rows.nth(0)).toContainText('BBC Radio 4');
	});
});
