import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const SESSION_KEY = 'google-drive-session';

const mocks = vi.hoisted(() => ({
	consumePendingGoogleDriveAccessToken: vi.fn(),
	fetchGoogleDriveUser: vi.fn(),
	getGoogleDriveClientId: vi.fn(),
	isGoogleDriveConfigured: vi.fn(),
	requestGoogleDriveAccessToken: vi.fn(),
	refreshGoogleDriveToken: vi.fn(),
	revokeGoogleDriveAccess: vi.fn(),
	fetch: vi.fn()
}));

vi.mock('$lib/google-drive', () => ({
	GOOGLE_DRIVE_DELETE_SCOPE: 'https://www.googleapis.com/auth/drive',
	GOOGLE_DRIVE_AUTH_SCOPE: 'https://www.googleapis.com/auth/drive',
	consumePendingGoogleDriveAccessToken: (...args: unknown[]) =>
		mocks.consumePendingGoogleDriveAccessToken(...args),
	fetchGoogleDriveUser: (...args: unknown[]) => mocks.fetchGoogleDriveUser(...args),
	getGoogleDriveClientId: () => mocks.getGoogleDriveClientId(),
	isGoogleDriveConfigured: () => mocks.isGoogleDriveConfigured(),
	requestGoogleDriveAccessToken: (...args: unknown[]) => mocks.requestGoogleDriveAccessToken(...args),
	refreshGoogleDriveToken: (...args: unknown[]) => mocks.refreshGoogleDriveToken(...args),
	revokeGoogleDriveAccess: (...args: unknown[]) => mocks.revokeGoogleDriveAccess(...args)
}));

async function loadModules() {
	vi.resetModules();
	const storeModule = await import('$lib/stores/googleDriveSession.svelte');
	const driveModule = await import('$lib/drive/driveSession.svelte');
	return {
		googleDriveSession: storeModule.googleDriveSession,
		createDriveSession: driveModule.createDriveSession
	};
}

function seedExpiredSession(overrides: Record<string, unknown> = {}) {
	const user = { displayName: 'Ada', emailAddress: 'ada@example.com' };
	localStorage.setItem(
		SESSION_KEY,
		JSON.stringify({
			accessToken: 'expired-access-token',
			refreshToken: 'stored-refresh-token',
			expiresAt: Date.now() - 10_000,
			scope: DRIVE_SCOPE,
			user,
			...overrides
		})
	);
	return user;
}

function makeDeck(
	createDriveSession: typeof import('$lib/drive/driveSession.svelte')['createDriveSession']
) {
	const addToast = vi.fn();
	const deck = createDriveSession({ addToast, clientId: 'web-client-id' });
	return { deck, addToast };
}

beforeEach(() => {
	localStorage.clear();
	mocks.consumePendingGoogleDriveAccessToken.mockReset().mockResolvedValue(null);
	mocks.fetchGoogleDriveUser.mockReset();
	mocks.getGoogleDriveClientId.mockReset().mockReturnValue('web-client-id');
	mocks.isGoogleDriveConfigured.mockReset().mockReturnValue(true);
	mocks.requestGoogleDriveAccessToken.mockReset();
	mocks.refreshGoogleDriveToken.mockReset();
	mocks.revokeGoogleDriveAccess.mockReset().mockResolvedValue(undefined);
	mocks.fetch.mockReset();
	vi.stubGlobal('fetch', mocks.fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('driveSession silent refresh', () => {
	it('ensureDriveAccessToken(false) renews via the store after pending native returns nothing', async () => {
		const user = seedExpiredSession();
		mocks.refreshGoogleDriveToken.mockResolvedValue({
			access_token: 'renewed-access-token',
			expires_in: 3600,
			scope: DRIVE_SCOPE,
			token_type: 'Bearer'
		});
		const { googleDriveSession, createDriveSession } = await loadModules();
		const { deck, addToast } = makeDeck(createDriveSession);

		const token = await deck.ensureDriveAccessToken(false);

		expect(token).toBe('renewed-access-token');
		expect(mocks.consumePendingGoogleDriveAccessToken).toHaveBeenCalledTimes(1);
		expect(mocks.refreshGoogleDriveToken).toHaveBeenCalledWith('stored-refresh-token');
		expect(mocks.consumePendingGoogleDriveAccessToken.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.refreshGoogleDriveToken.mock.invocationCallOrder[0]
		);
		expect(deck.accessToken).toBe('renewed-access-token');
		expect(deck.expiresAt).toBeGreaterThan(Date.now());
		expect(deck.user).toEqual(user);
		expect(deck.error).toBe('');
		expect(addToast).not.toHaveBeenCalled();
		expect(mocks.requestGoogleDriveAccessToken).not.toHaveBeenCalled();
		const stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
		expect(stored.accessToken).toBe('renewed-access-token');
		expect(googleDriveSession.accessToken).toBe('renewed-access-token');
	});

	it('non-interactive renewal failure returns null without a toast', async () => {
		seedExpiredSession();
		mocks.refreshGoogleDriveToken.mockRejectedValue(new Error('Failed to fetch'));
		const { googleDriveSession, createDriveSession } = await loadModules();
		const { deck, addToast } = makeDeck(createDriveSession);

		const token = await deck.ensureDriveAccessToken(false);

		expect(token).toBeNull();
		expect(deck.error).toBe('Failed to fetch');
		expect(addToast).not.toHaveBeenCalled();
		expect(mocks.requestGoogleDriveAccessToken).not.toHaveBeenCalled();
		expect(googleDriveSession.refreshToken).toBe('stored-refresh-token');
	});

	it('interactive renewal failure toasts and returns null', async () => {
		seedExpiredSession();
		mocks.refreshGoogleDriveToken.mockRejectedValue(
			Object.assign(new Error('Google Drive token refresh failed: invalid_grant (HTTP 400)'), {
				invalidGrant: true
			})
		);
		const { createDriveSession } = await loadModules();
		const { deck, addToast } = makeDeck(createDriveSession);

		const token = await deck.ensureDriveAccessToken(true);

		expect(token).toBeNull();
		expect(addToast).toHaveBeenCalledTimes(1);
		expect(addToast).toHaveBeenCalledWith({
			message: 'Google Drive sign-in expired. Sign in again to continue.',
			type: 'error'
		});
		expect(deck.error).toBe('Google Drive sign-in expired. Sign in again to continue.');
		expect(mocks.requestGoogleDriveAccessToken).not.toHaveBeenCalled();
	});

	it('a valid deck token short-circuits hydration and renewal', async () => {
		seedExpiredSession();
		const { googleDriveSession, createDriveSession } = await loadModules();
		const hydrateSpy = vi.spyOn(googleDriveSession, 'hydrateFromStorage');
		const { deck, addToast } = makeDeck(createDriveSession);
		deck.accessToken = 'valid-deck-token';
		deck.expiresAt = Date.now() + 3_600_000;

		const token = await deck.ensureDriveAccessToken(false);

		expect(token).toBe('valid-deck-token');
		expect(hydrateSpy).not.toHaveBeenCalled();
		expect(mocks.consumePendingGoogleDriveAccessToken).not.toHaveBeenCalled();
		expect(mocks.refreshGoogleDriveToken).not.toHaveBeenCalled();
		expect(mocks.requestGoogleDriveAccessToken).not.toHaveBeenCalled();
		expect(addToast).not.toHaveBeenCalled();
	});
});
