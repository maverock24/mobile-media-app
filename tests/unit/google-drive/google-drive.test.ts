import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	platform: { value: 'web' as 'android' | 'web' },
	nativeAuthorize: vi.fn(),
	consumePending: vi.fn(),
	browserAuthorize: vi.fn(),
	fetch: vi.fn()
}));

vi.mock('@capacitor/core', () => ({
	Capacitor: { getPlatform: () => mocks.platform.value },
	registerPlugin: (name: string) => {
		if (name === 'GoogleDriveNative') {
			return {
				authorize: (...args: unknown[]) => mocks.nativeAuthorize(...args),
				consumePendingAuthorizationResult: (...args: unknown[]) => mocks.consumePending(...args)
			};
		}
		if (name === 'GoogleDriveBrowserAuth') {
			return { authorize: (...args: unknown[]) => mocks.browserAuthorize(...args) };
		}
		throw new Error(`Unexpected plugin: ${name}`);
	}
}));

beforeAll(() => {
	if (!globalThis.crypto?.subtle) {
		Object.defineProperty(globalThis, 'crypto', {
			value: webcrypto as unknown as Crypto,
			configurable: true
		});
	}
});

async function loadGoogleDrive(desktopClientId: string) {
	vi.resetModules();
	vi.doMock('$env/static/public', () => ({
		PUBLIC_GOOGLE_CLIENT_ID: 'web-client-id',
		PUBLIC_GOOGLE_DESKTOP_CLIENT_ID: desktopClientId
	}));
	return await import('$lib/google-drive');
}

function mockJsonResponse(body: unknown, status = 200): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => JSON.stringify(body)
	} as unknown as Response;
}

beforeEach(() => {
	mocks.platform.value = 'web';
	mocks.nativeAuthorize.mockReset();
	mocks.consumePending.mockReset().mockResolvedValue({});
	mocks.browserAuthorize.mockReset();
	mocks.fetch.mockReset();
	vi.stubGlobal('fetch', mocks.fetch);
	localStorage.clear();
	delete (window as { google?: unknown }).google;
	delete window.__GOOGLE_DESKTOP_CLIENT_ID__;
});

afterEach(() => {
	vi.unstubAllGlobals();
	localStorage.clear();
	delete (window as { google?: unknown }).google;
	delete window.__GOOGLE_DESKTOP_CLIENT_ID__;
});

describe('google-drive auth flows', () => {
	it('web still uses the GIS token client and never the native bridge', async () => {
		const initTokenClient = vi.fn((config: {
			client_id: string;
			scope: string;
			callback: (response: {
				access_token?: string;
				expires_in?: number;
				scope?: string;
				token_type?: string;
			}) => void;
		}) => ({
			requestAccessToken: vi.fn(() => {
				config.callback({
					access_token: 'gis-access-token',
					expires_in: 3599,
					scope: 'https://www.googleapis.com/auth/drive',
					token_type: 'Bearer'
				});
			})
		}));
		window.google = { accounts: { oauth2: { initTokenClient, revoke: vi.fn() } } };
		const googleDrive = await loadGoogleDrive('desktop-client-id');

		const result = await googleDrive.requestGoogleDriveAccessToken();

		expect(initTokenClient).toHaveBeenCalledTimes(1);
		expect(initTokenClient.mock.calls[0][0]).toMatchObject({
			client_id: 'web-client-id',
			scope: 'https://www.googleapis.com/auth/drive'
		});
		expect(result.access_token).toBe('gis-access-token');
		expect(mocks.nativeAuthorize).not.toHaveBeenCalled();
		expect(mocks.browserAuthorize).not.toHaveBeenCalled();
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	it('maps an android Play Services token without the browser flow', async () => {
		mocks.platform.value = 'android';
		mocks.nativeAuthorize.mockResolvedValue({
			accessToken: 'play-services-token',
			expiresIn: 1800,
			grantedScopes: ['https://www.googleapis.com/auth/drive']
		});
		const googleDrive = await loadGoogleDrive('desktop-client-id');

		const result = await googleDrive.requestGoogleDriveAccessToken();

		expect(mocks.nativeAuthorize).toHaveBeenCalledWith({
			interactive: true,
			scopes: ['https://www.googleapis.com/auth/drive']
		});
		expect(mocks.browserAuthorize).not.toHaveBeenCalled();
		expect(mocks.fetch).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			access_token: 'play-services-token',
			expires_in: 1800,
			scope: 'https://www.googleapis.com/auth/drive',
			token_type: 'Bearer'
		});
	});

	it('runs the browser PKCE flow on android when Play Services are unavailable', async () => {
		mocks.platform.value = 'android';
		mocks.nativeAuthorize.mockResolvedValue({ unavailable: true });
		mocks.browserAuthorize.mockResolvedValue({
			code: 'browser-auth-code',
			redirectUri: 'http://127.0.0.1:45678'
		});
		mocks.fetch.mockResolvedValue(
			mockJsonResponse({
				access_token: 'browser-access-token',
				expires_in: 3599,
				refresh_token: 'browser-refresh-token',
				scope: 'https://www.googleapis.com/auth/drive',
				token_type: 'Bearer'
			})
		);
		const googleDrive = await loadGoogleDrive('desktop-client-id');

		const result = await googleDrive.requestGoogleDriveAccessToken();

		expect(mocks.nativeAuthorize).toHaveBeenCalledTimes(1);
		expect(mocks.browserAuthorize).toHaveBeenCalledTimes(1);
		const browserOptions = mocks.browserAuthorize.mock.calls[0][0] as {
			clientId: string;
			scopes: string[];
			codeChallenge: string;
			state: string;
		};
		expect(browserOptions.clientId).toBe('desktop-client-id');
		expect(browserOptions.scopes).toEqual(['https://www.googleapis.com/auth/drive']);
		expect(browserOptions.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(browserOptions.state.length).toBeGreaterThan(0);

		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		const [url, init] = mocks.fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://oauth2.googleapis.com/token');
		expect(init.method).toBe('POST');
		const form = new URLSearchParams(String(init.body));
		expect(form.get('code')).toBe('browser-auth-code');
		expect(form.get('client_id')).toBe('desktop-client-id');
		expect(form.get('redirect_uri')).toBe('http://127.0.0.1:45678');
		expect(form.get('grant_type')).toBe('authorization_code');
		expect(form.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);

		expect(result).toMatchObject({
			access_token: 'browser-access-token',
			expires_in: 3599,
			refresh_token: 'browser-refresh-token',
			scope: 'https://www.googleapis.com/auth/drive',
			token_type: 'Bearer'
		});
	});

	it('rejects the android unavailable fallback without a desktop client id', async () => {
		mocks.platform.value = 'android';
		mocks.nativeAuthorize.mockResolvedValue({ unavailable: true });
		const googleDrive = await loadGoogleDrive('');

		await expect(googleDrive.requestGoogleDriveAccessToken()).rejects.toThrow(
			/PUBLIC_GOOGLE_DESKTOP_CLIENT_ID/
		);
		expect(mocks.browserAuthorize).not.toHaveBeenCalled();
		expect(mocks.fetch).not.toHaveBeenCalled();
	});

	it('prefers the runtime desktop client id override over the env value', async () => {
		mocks.platform.value = 'android';
		window.__GOOGLE_DESKTOP_CLIENT_ID__ = 'runtime-desktop-client-id';
		mocks.nativeAuthorize.mockResolvedValue({ unavailable: true });
		mocks.browserAuthorize.mockResolvedValue({
			code: 'browser-auth-code',
			redirectUri: 'http://127.0.0.1:45678'
		});
		mocks.fetch.mockResolvedValue(
			mockJsonResponse({
				access_token: 'browser-access-token',
				expires_in: 3599,
				scope: 'https://www.googleapis.com/auth/drive'
			})
		);
		const googleDrive = await loadGoogleDrive('env-desktop-client-id');

		await googleDrive.requestGoogleDriveAccessToken();

		expect((mocks.browserAuthorize.mock.calls[0][0] as { clientId: string }).clientId).toBe(
			'runtime-desktop-client-id'
		);
		const form = new URLSearchParams(
			String((mocks.fetch.mock.calls[0] as [string, RequestInit])[1].body)
		);
		expect(form.get('client_id')).toBe('runtime-desktop-client-id');
	});

	it('lets the googleDriveBrowserAuth setting force the browser flow on android', async () => {
		mocks.platform.value = 'android';
		mocks.nativeAuthorize.mockResolvedValue({
			accessToken: 'play-services-token',
			expiresIn: 1800,
			grantedScopes: ['https://www.googleapis.com/auth/drive']
		});
		mocks.browserAuthorize.mockResolvedValue({
			code: 'browser-auth-code',
			redirectUri: 'http://127.0.0.1:45678'
		});
		mocks.fetch.mockResolvedValue(
			mockJsonResponse({
				access_token: 'browser-access-token',
				expires_in: 3599,
				scope: 'https://www.googleapis.com/auth/drive',
				token_type: 'Bearer'
			})
		);

		localStorage.setItem('app-settings', JSON.stringify({ googleDriveBrowserAuth: true }));
		let googleDrive = await loadGoogleDrive('desktop-client-id');
		const browserResult = await googleDrive.requestGoogleDriveAccessToken();

		expect(mocks.nativeAuthorize).not.toHaveBeenCalled();
		expect(mocks.browserAuthorize).toHaveBeenCalledTimes(1);
		expect(browserResult.access_token).toBe('browser-access-token');

		mocks.nativeAuthorize.mockClear();
		mocks.browserAuthorize.mockClear();
		mocks.fetch.mockClear();
		localStorage.setItem('app-settings', JSON.stringify({ googleDriveBrowserAuth: false }));
		googleDrive = await loadGoogleDrive('desktop-client-id');
		const nativeResult = await googleDrive.requestGoogleDriveAccessToken();

		expect(mocks.nativeAuthorize).toHaveBeenCalledTimes(1);
		expect(mocks.browserAuthorize).not.toHaveBeenCalled();
		expect(nativeResult.access_token).toBe('play-services-token');
	});
});
