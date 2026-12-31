import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SETTINGS_KEY = 'app-settings';

async function loadSettings() {
	vi.resetModules();
	const mod = await import('$lib/stores/settings.svelte');
	return mod;
}

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	localStorage.clear();
});

describe('appSettings.googleDriveBrowserAuth', () => {
	it('defaults to false and round-trips through persistence', async () => {
		let { appSettings } = await loadSettings();
		expect(appSettings.googleDriveBrowserAuth).toBe(false);

		appSettings.googleDriveBrowserAuth = true;
		await Promise.resolve();
		await Promise.resolve();

		const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as {
			googleDriveBrowserAuth?: boolean;
		};
		expect(stored.googleDriveBrowserAuth).toBe(true);

		({ appSettings } = await loadSettings());
		expect(appSettings.googleDriveBrowserAuth).toBe(true);
	});
});
