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

/** Answer the featured station's stream from the local fixture and open Radio. */
async function startFeaturedStation(page: Page) {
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
	await page.locator('button').filter({ hasText: 'BBC Radio 4' }).first().click();
	await expect(miniPlayer(page)).toContainText('BBC Radio 4', { timeout: 10_000 });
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
