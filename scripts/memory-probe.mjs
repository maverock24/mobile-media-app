#!/usr/bin/env node
/**
 * Heap probe for the web build.
 *
 * Answers "how much memory does the app hold after a given journey", which the
 * static analysis in docs/performance-analysis.md could not. It drives the
 * preview build through the same flows a phone session takes, forces a GC at
 * each checkpoint, and prints the retained V8 heap plus the DOM node count.
 *
 * Usage:
 *   npx vite build
 *   npx vite preview --host 127.0.0.1 --port 4177 &
 *   node scripts/memory-probe.mjs                       # 500-track library
 *   BASE=http://127.0.0.1:4177 LIBSIZE=2000 node scripts/memory-probe.mjs
 *
 * Notes:
 * - The library is a set of copies of tests/e2e/fixtures/silence.mp3 loaded
 *   through the web folder input, so the numbers are comparable between runs.
 * - Radio streams are answered from the same fixture; the now-playing endpoint
 *   is stubbed, so no network is needed.
 * - These are Chromium numbers, not the Android WebView's. They rank causes and
 *   show growth; they do not predict a device's absolute ceiling.
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://127.0.0.1:4177';
const LIBSIZE = Number(process.env.LIBSIZE ?? 500);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests/e2e/fixtures/silence.mp3');

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);

async function check(label) {
	// Two collections: the first frees the churn, the second measures what is
	// still reachable, which is what a phone has to live with.
	for (let i = 0; i < 2; i++) {
		await cdp.send('HeapProfiler.collectGarbage');
		await page.waitForTimeout(200);
	}
	const { usedSize } = await cdp.send('Runtime.getHeapUsage');
	const dom = await page.evaluate(() => document.getElementsByTagName('*').length);
	console.log(
		`${label.padEnd(34)} ${(usedSize / 1048576).toFixed(1).padStart(7)} MB  ${String(dom).padStart(6)} nodes`
	);
	return usedSize;
}

await page.route('https://stream.live.vc.bbcmedia.co.uk/**', (route) =>
	route.fulfill({ status: 200, contentType: 'audio/mpeg', body: fs.readFileSync(FIXTURE) })
);
await page.route('**/api/radio/now-playing**', (route) => route.fulfill({ json: { title: 'Probe Track' } }));

await page.goto(`${BASE}/`, { waitUntil: 'load' });
await page.waitForSelector('body[data-hydrated]', { timeout: 20000 }).catch(() => {
	console.error('hydration did not complete: is a fresh build being served on BASE?');
	process.exit(1);
});
await page.waitForTimeout(800);
const boot = await check('boot');

const tab = (name) => page.getByRole('tab', { name, exact: true });
for (let round = 0; round < 5; round++) {
	for (const name of ['Podcasts', 'Radio', 'Weather', 'Settings', 'Music']) {
		await tab(name).click();
		await page.waitForTimeout(120);
	}
}
await check('after 25 tab switches');

await tab('Radio').click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Search', exact: true }).first().click();
await page.waitForTimeout(300);
for (let i = 0; i < 30; i++) {
	await page.locator('button').filter({ hasText: 'BBC Radio 1' }).first().click();
	await page.waitForTimeout(60);
}
await check('after 30 station switches');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-probe-'));
for (let i = 0; i < LIBSIZE; i++) {
	fs.copyFileSync(FIXTURE, path.join(dir, `Track ${String(i).padStart(5, '0')}.mp3`));
}
await tab('Music').click();
await page.waitForTimeout(400);
await Promise.all([
	page.waitForEvent('filechooser').then((chooser) => chooser.setFiles(dir)),
	page.evaluate(() => {
		const input = document.querySelector('input[type="file"][multiple]');
		if (input) {
			input.style.display = 'block';
			input.click();
		}
	}),
]);
await page.waitForTimeout(6000);
const library = await check(`${LIBSIZE}-track library`);

// A reload restores the library from IndexedDB into every mounted deck, which is
// the path where a per-deck duplicate would show up.
await page.reload({ waitUntil: 'load' });
await page.waitForSelector('body[data-hydrated]', { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(6000);
await check('after reload (cache restore)');

console.log('\nper rendered row (crude):', LIBSIZE > 0 ? `${(((library - boot) / 1048576 / LIBSIZE) * 1024).toFixed(1)} KB` : 'n/a');
fs.rmSync(dir, { recursive: true, force: true });
await browser.close();
