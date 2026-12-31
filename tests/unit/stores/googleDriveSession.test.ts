import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const SESSION_KEY = 'google-drive-session';

const mocks = vi.hoisted(() => ({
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
	fetchGoogleDriveUser: (...args: unknown[]) => mocks.fetchGoogleDriveUser(...args),
	getGoogleDriveClientId: () => mocks.getGoogleDriveClientId(),
	isGoogleDriveConfigured: () => mocks.isGoogleDriveConfigured(),
	requestGoogleDriveAccessToken: (...args: unknown[]) => mocks.requestGoogleDriveAccessToken(...args),
	refreshGoogleDriveToken: (...args: unknown[]) => mocks.refreshGoogleDriveToken(...args),
	revokeGoogleDriveAccess: (...args: unknown[]) => mocks.revokeGoogleDriveAccess(...args)
}));

async function loadSession() {
	vi.resetModules();
	const mod = await import('$lib/stores/googleDriveSession.svelte');
	return mod.googleDriveSession;
}

function seedSession(session: Record<string, unknown>) {
	localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

beforeEach(() => {
	localStorage.clear();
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

describe('googleDriveSession refresh token lifecycle', () => {
	it('hydrate restores refreshToken and accepts expired access with a refresh token', async () => {
		const session = await loadSession();
		const expiresAt = Date.now() - 10_000;
		seedSession({
			accessToken: 'expired-access-token',
			refreshToken: 'stored-refresh-token',
			expiresAt,
			scope: DRIVE_SCOPE,
			user: { displayName: 'Ada', emailAddress: 'ada@example.com' }
		});

		session.hydrateFromStorage();

		expect(session.refreshToken).toBe('stored-refresh-token');
		expect(session.accessToken).toBe('expired-access-token');
		expect(session.expiresAt).toBe(expiresAt);
		expect(session.scope).toBe(DRIVE_SCOPE);
	});

	it('persist keeps the entry when access is expired but a refresh token is present and removes it without one', async () => {
		const session = await loadSession();
		session.accessToken = 'expired-access-token';
		session.refreshToken = 'stored-refresh-token';
		session.expiresAt = Date.now() - 1000;
		session.scope = DRIVE_SCOPE;

		session.persist();

		const kept = localStorage.getItem(SESSION_KEY);
		expect(kept).not.toBeNull();
		expect(JSON.parse(kept ?? '{}').refreshToken).toBe('stored-refresh-token');

		session.refreshToken = '';
		session.persist();

		expect(localStorage.getItem(SESSION_KEY)).toBeNull();
	});

	it('ensureAccessToken(false) renews a stale token and persists it', async () => {
		seedSession({
			accessToken: 'expired-access-token',
			refreshToken: 'stored-refresh-token',
			expiresAt: Date.now() - 10_000,
			scope: DRIVE_SCOPE
		});
		mocks.refreshGoogleDriveToken.mockResolvedValue({
			access_token: 'renewed-access-token',
			expires_in: 3600,
			scope: DRIVE_SCOPE,
			token_type: 'Bearer'
		});
		const session = await loadSession();

		const token = await session.ensureAccessToken(false);

		expect(token).toBe('renewed-access-token');
		expect(mocks.refreshGoogleDriveToken).toHaveBeenCalledWith('stored-refresh-token');
		expect(session.accessToken).toBe('renewed-access-token');
		expect(session.expiresAt).toBeGreaterThan(Date.now());
		expect(session.error).toBe('');
		const stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
		expect(stored.accessToken).toBe('renewed-access-token');
		expect(stored.refreshToken).toBe('stored-refresh-token');
	});

	it('renew keeps the stored scope when the response omits scope', async () => {
		seedSession({
			accessToken: 'expired-access-token',
			refreshToken: 'stored-refresh-token',
			expiresAt: Date.now() - 10_000,
			scope: DRIVE_SCOPE
		});
		mocks.refreshGoogleDriveToken.mockResolvedValue({
			access_token: 'renewed-access-token',
			expires_in: 3600,
			token_type: 'Bearer'
		});
		const session = await loadSession();

		const token = await session.renewAccessToken();

		expect(token).toBe('renewed-access-token');
		expect(session.scope).toBe(DRIVE_SCOPE);
		expect(session.hasDriveDeleteScope()).toBe(true);
		const stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
		expect(stored.scope).toBe(DRIVE_SCOPE);
	});

	it('invalid_grant clears to UNAUTHENTICATED and removes localStorage', async () => {
		seedSession({
			accessToken: 'expired-access-token',
			refreshToken: 'stored-refresh-token',
			expiresAt: Date.now() - 10_000,
			scope: DRIVE_SCOPE,
			user: { displayName: 'Ada', emailAddress: 'ada@example.com' }
		});
		mocks.refreshGoogleDriveToken.mockRejectedValue(
			Object.assign(
				new Error('Google Drive token refresh failed: invalid_grant: Token has been expired or revoked. (HTTP 400)'),
				{ invalidGrant: true }
			)
		);
		const session = await loadSession();

		const token = await session.ensureAccessToken(false);

		expect(token).toBeNull();
		expect(session.accessToken).toBe('');
		expect(session.refreshToken).toBe('');
		expect(session.expiresAt).toBe(0);
		expect(session.scope).toBe('');
		expect(session.user).toBeNull();
		expect(session.error).toMatch(/sign-in expired/i);
		expect(localStorage.getItem(SESSION_KEY)).toBeNull();
	});

	it('network failure returns null and keeps the refresh token', async () => {
		seedSession({
			accessToken: 'expired-access-token',
			refreshToken: 'stored-refresh-token',
			expiresAt: Date.now() - 10_000,
			scope: DRIVE_SCOPE
		});
		mocks.refreshGoogleDriveToken.mockRejectedValue(new Error('Failed to fetch'));
		const session = await loadSession();

		const token = await session.ensureAccessToken(false);

		expect(token).toBeNull();
		expect(mocks.refreshGoogleDriveToken).toHaveBeenCalledTimes(1);
		expect(session.refreshToken).toBe('stored-refresh-token');
		expect(session.error).toBe('Failed to fetch');
		const stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
		expect(stored.refreshToken).toBe('stored-refresh-token');
	});

	it('no refresh token means no refresh call and a null result', async () => {
		const session = await loadSession();
		session.accessToken = 'expired-access-token';
		session.refreshToken = '';
		session.expiresAt = Date.now() - 10_000;
		session.scope = DRIVE_SCOPE;

		const token = await session.ensureAccessToken(false);

		expect(token).toBeNull();
		expect(mocks.refreshGoogleDriveToken).not.toHaveBeenCalled();
		expect(session.error).toBe('');
	});
});
