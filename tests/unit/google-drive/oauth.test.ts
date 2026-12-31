import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	GoogleDriveRefreshError,
	buildGoogleDriveAuthorizationUrl,
	createPkcePair,
	exchangeGoogleDriveAuthorizationCode,
	refreshGoogleDriveAccessToken
} from '$lib/google-drive-oauth';

beforeAll(() => {
	if (!globalThis.crypto?.subtle) {
		Object.defineProperty(globalThis, 'crypto', {
			value: webcrypto as unknown as Crypto,
			configurable: true
		});
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function base64UrlDecode(value: string): Uint8Array {
	const padded = value
		.replace(/-/g, '+')
		.replace(/_/g, '/')
		+ '='.repeat((4 - (value.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function mockJsonResponse(
	body: unknown,
	init: { ok?: boolean; status?: number } = {}
): Response {
	const status = init.status ?? 200;
	return {
		ok: init.ok ?? (status >= 200 && status < 300),
		status,
		json: async () => body,
		text: async () => JSON.stringify(body)
	} as unknown as Response;
}

const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('google-drive-oauth', () => {
	it('createPkcePair matches the RFC 7636 vector', async () => {
		const vectorBytes = base64UrlDecode(RFC_VERIFIER);
		const randomSpy = vi
			.spyOn(globalThis.crypto, 'getRandomValues')
			.mockImplementation((array: ArrayBufferView) => {
				(array as Uint8Array).set(vectorBytes);
				return array;
			});

		const pair = await createPkcePair();

		expect(randomSpy).toHaveBeenCalled();
		expect(pair.verifier).toBe(RFC_VERIFIER);
		expect(pair.challenge).toBe(RFC_CHALLENGE);
	});

	it('verifier is base64url and at least 43 chars', async () => {
		const pair = await createPkcePair();
		expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
		expect(pair.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	it('auth URL carries code+PKCE+offline+consent+state and 127.0.0.1 redirect', () => {
		const authUrl = buildGoogleDriveAuthorizationUrl({
			clientId: 'desktop-client-id',
			redirectUri: 'http://127.0.0.1:54321',
			scope: 'https://www.googleapis.com/auth/drive',
			codeChallenge: 'code-challenge-value',
			state: 'state-value'
		});
		const url = new URL(authUrl);

		expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
		expect(url.searchParams.get('client_id')).toBe('desktop-client-id');
		expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:54321');
		expect(url.searchParams.get('response_type')).toBe('code');
		expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive');
		expect(url.searchParams.get('access_type')).toBe('offline');
		expect(url.searchParams.get('prompt')).toBe('consent');
		expect(url.searchParams.get('code_challenge')).toBe('code-challenge-value');
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		expect(url.searchParams.get('state')).toBe('state-value');
	});

	it('code exchange posts all form fields and returns tokens incl. refresh_token', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse({
				access_token: 'access-token',
				expires_in: 3599,
				refresh_token: 'refresh-token',
				scope: 'https://www.googleapis.com/auth/drive',
				token_type: 'Bearer'
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const tokens = await exchangeGoogleDriveAuthorizationCode({
			code: 'auth-code',
			clientId: 'desktop-client-id',
			redirectUri: 'http://127.0.0.1:54321',
			codeVerifier: 'code-verifier'
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://oauth2.googleapis.com/token');
		expect(init.method).toBe('POST');
		expect(init.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
		const form = new URLSearchParams(String(init.body));
		expect(form.get('code')).toBe('auth-code');
		expect(form.get('client_id')).toBe('desktop-client-id');
		expect(form.get('redirect_uri')).toBe('http://127.0.0.1:54321');
		expect(form.get('grant_type')).toBe('authorization_code');
		expect(form.get('code_verifier')).toBe('code-verifier');
		expect(tokens).toMatchObject({
			access_token: 'access-token',
			expires_in: 3599,
			refresh_token: 'refresh-token',
			scope: 'https://www.googleapis.com/auth/drive',
			token_type: 'Bearer'
		});
	});

	it('non-200 rejects with error body', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse(
				{ error: 'invalid_request', error_description: 'Malformed auth code.' },
				{ status: 400 }
			)
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			exchangeGoogleDriveAuthorizationCode({
				code: 'auth-code',
				clientId: 'desktop-client-id',
				redirectUri: 'http://127.0.0.1:54321',
				codeVerifier: 'code-verifier'
			})
		).rejects.toThrow(/invalid_request.*Malformed auth code\./);
	});

	it('refresh preserves old refresh token when absent', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse({
				access_token: 'fresh-access-token',
				expires_in: 3599,
				token_type: 'Bearer'
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const tokens = await refreshGoogleDriveAccessToken({
			refreshToken: 'old-refresh-token',
			clientId: 'desktop-client-id'
		});

		expect(tokens.refresh_token).toBe('old-refresh-token');
		expect(tokens.access_token).toBe('fresh-access-token');
		const form = new URLSearchParams(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
		expect(form.get('grant_type')).toBe('refresh_token');
		expect(form.get('refresh_token')).toBe('old-refresh-token');
		expect(form.get('client_id')).toBe('desktop-client-id');
	});

	it('HTTP 400 invalid_grant throws typed error', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse(
				{ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
				{ status: 400 }
			)
		);
		vi.stubGlobal('fetch', fetchMock);

		const error = await refreshGoogleDriveAccessToken({
			refreshToken: 'old-refresh-token',
			clientId: 'desktop-client-id'
		}).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(GoogleDriveRefreshError);
		expect((error as GoogleDriveRefreshError).invalidGrant).toBe(true);
	});
});
