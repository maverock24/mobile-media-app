import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	platform: { value: 'android' as 'android' | 'web' },
	nativeAuthorize: vi.fn(),
	consumePending: vi.fn(),
	browserAuthorize: vi.fn()
}));

vi.mock('@capacitor/core', () => ({
	Capacitor: { getPlatform: () => mocks.platform.value },
	registerPlugin: (name: string) => {
		if (name === 'GoogleDriveNative') {
			return {
				authorize: (...args: unknown[]) => mocks.nativeAuthorize(...args),
				consumePendingAuthorizationResult: () => mocks.consumePending()
			};
		}
		if (name === 'GoogleDriveBrowserAuth') {
			return { authorize: (...args: unknown[]) => mocks.browserAuthorize(...args) };
		}
		throw new Error(`Unexpected plugin: ${name}`);
	}
}));

const {
	consumePendingNativeGoogleDriveAccessToken,
	isNativeGoogleDriveAuthAvailable,
	requestNativeGoogleDriveAccessToken,
	requestNativeGoogleDriveBrowserAuthorization
} = await import('$lib/google-drive-native');

beforeEach(() => {
	mocks.platform.value = 'android';
	mocks.nativeAuthorize.mockReset().mockResolvedValue({
		accessToken: 'ya29.token',
		expiresIn: 3600,
		grantedScopes: ['https://www.googleapis.com/auth/drive']
	});
	mocks.consumePending.mockReset().mockResolvedValue({});
	mocks.browserAuthorize.mockReset();
});

describe('google-drive-native', () => {
	it('reports the native auth gate only on android', () => {
		mocks.platform.value = 'android';
		expect(isNativeGoogleDriveAuthAvailable()).toBe(true);

		mocks.platform.value = 'web';
		expect(isNativeGoogleDriveAuthAvailable()).toBe(false);
	});

	it('returns Play Services unavailable without throwing', async () => {
		mocks.nativeAuthorize.mockResolvedValue({ unavailable: true });

		const result = await requestNativeGoogleDriveAccessToken({
			scopes: ['https://www.googleapis.com/auth/drive']
		});

		expect(result).toEqual({ unavailable: true });
		expect(mocks.nativeAuthorize).toHaveBeenCalledTimes(1);
	});

	it('resolves an unavailable native result carrying no accessToken', async () => {
		mocks.nativeAuthorize.mockResolvedValue({ unavailable: true });

		const result = await requestNativeGoogleDriveAccessToken({
			scopes: ['https://www.googleapis.com/auth/drive']
		});

		expect(result).toEqual({ unavailable: true });
		expect('accessToken' in result).toBe(false);
	});

	it('rejects native requests off android', async () => {
		mocks.platform.value = 'web';

		await expect(
			requestNativeGoogleDriveAccessToken({
				scopes: ['https://www.googleapis.com/auth/drive']
			})
		).rejects.toThrow(/only available on Android/);
		await expect(
			requestNativeGoogleDriveBrowserAuthorization({
				clientId: 'desktop-client-id',
				scopes: ['https://www.googleapis.com/auth/drive'],
				codeChallenge: 'challenge',
				state: 'state'
			})
		).rejects.toThrow(/only available on Android/);
		expect(mocks.nativeAuthorize).not.toHaveBeenCalled();
		expect(mocks.browserAuthorize).not.toHaveBeenCalled();
	});

	it('forwards the browser auth options and returns code plus redirectUri', async () => {
		mocks.browserAuthorize.mockResolvedValue({
			code: '4/0authcode',
			redirectUri: 'http://127.0.0.1:45678'
		});

		const result = await requestNativeGoogleDriveBrowserAuthorization({
			clientId: 'desktop-client-id',
			scopes: ['https://www.googleapis.com/auth/drive'],
			codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
			state: 'state-token'
		});

		expect(mocks.browserAuthorize).toHaveBeenCalledTimes(1);
		expect(mocks.browserAuthorize).toHaveBeenCalledWith({
			clientId: 'desktop-client-id',
			scopes: ['https://www.googleapis.com/auth/drive'],
			codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
			state: 'state-token'
		});
		expect(result).toEqual({
			code: '4/0authcode',
			redirectUri: 'http://127.0.0.1:45678'
		});
	});

	it('returns null when there is no pending native result', async () => {
		mocks.consumePending.mockResolvedValue({});

		await expect(consumePendingNativeGoogleDriveAccessToken()).resolves.toBeNull();
		expect(mocks.consumePending).toHaveBeenCalledTimes(1);
	});
});
