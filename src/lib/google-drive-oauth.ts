const GOOGLE_ACCOUNTS_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface GoogleDrivePkcePair {
	verifier: string;
	challenge: string;
}

export interface GoogleDriveAuthorizationUrlOptions {
	clientId: string;
	redirectUri: string;
	scope: string;
	codeChallenge: string;
	state: string;
}

export interface GoogleDriveOAuthTokenResponse {
	access_token: string;
	expires_in?: number;
	refresh_token?: string;
	scope?: string;
	token_type?: string;
}

export interface GoogleDriveCodeExchangeOptions {
	code: string;
	clientId: string;
	redirectUri: string;
	codeVerifier: string;
}

export interface GoogleDriveRefreshOptions {
	refreshToken: string;
	clientId: string;
}

export class GoogleDriveRefreshError extends Error {
	readonly invalidGrant: boolean;

	constructor(message: string, invalidGrant: boolean) {
		super(message);
		this.name = 'GoogleDriveRefreshError';
		this.invalidGrant = invalidGrant;
	}
}

export function base64UrlEncode(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createPkceChallenge(verifier: string): Promise<string> {
	const encoded = new TextEncoder().encode(verifier);
	const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
	return base64UrlEncode(new Uint8Array(digest));
}

export async function createPkcePair(): Promise<GoogleDrivePkcePair> {
	const verifierBytes = new Uint8Array(32);
	globalThis.crypto.getRandomValues(verifierBytes);
	const verifier = base64UrlEncode(verifierBytes);
	const challenge = await createPkceChallenge(verifier);
	return { verifier, challenge };
}

export function buildGoogleDriveAuthorizationUrl(
	options: GoogleDriveAuthorizationUrlOptions
): string {
	const url = new URL(GOOGLE_ACCOUNTS_AUTH_URL);
	url.searchParams.set('client_id', options.clientId);
	url.searchParams.set('redirect_uri', options.redirectUri);
	url.searchParams.set('response_type', 'code');
	url.searchParams.set('scope', options.scope);
	url.searchParams.set('access_type', 'offline');
	url.searchParams.set('prompt', 'consent');
	url.searchParams.set('code_challenge', options.codeChallenge);
	url.searchParams.set('code_challenge_method', 'S256');
	url.searchParams.set('state', options.state);
	return url.toString();
}

async function readGoogleDriveTokenError(response: Response): Promise<string> {
	const rawBody = await response.text().catch(() => '');
	if (!rawBody) {
		return `HTTP ${response.status}`;
	}
	try {
		const body = JSON.parse(rawBody) as { error?: string; error_description?: string };
		const detail = [body.error, body.error_description].filter(Boolean).join(': ');
		if (detail) {
			return `${detail} (HTTP ${response.status})`;
		}
	} catch {
		// Fall through to the raw body.
	}
	return `${rawBody} (HTTP ${response.status})`;
}

async function postGoogleDriveTokenRequest(
	params: URLSearchParams
): Promise<GoogleDriveOAuthTokenResponse> {
	const response = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: params.toString()
	});
	if (!response.ok) {
		throw new Error(`Google Drive token request failed: ${await readGoogleDriveTokenError(response)}`);
	}
	return (await response.json()) as GoogleDriveOAuthTokenResponse;
}

export async function exchangeGoogleDriveAuthorizationCode(
	options: GoogleDriveCodeExchangeOptions
): Promise<GoogleDriveOAuthTokenResponse> {
	const params = new URLSearchParams({
		code: options.code,
		client_id: options.clientId,
		redirect_uri: options.redirectUri,
		grant_type: 'authorization_code',
		code_verifier: options.codeVerifier
	});
	return await postGoogleDriveTokenRequest(params);
}

export async function refreshGoogleDriveAccessToken(
	options: GoogleDriveRefreshOptions
): Promise<GoogleDriveOAuthTokenResponse> {
	const params = new URLSearchParams({
		refresh_token: options.refreshToken,
		client_id: options.clientId,
		grant_type: 'refresh_token'
	});
	const response = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: params.toString()
	});
	if (!response.ok) {
		const detail = await readGoogleDriveTokenError(response);
		const message = `Google Drive token refresh failed: ${detail}`;
		if (response.status === 400 || response.status === 401) {
			throw new GoogleDriveRefreshError(message, true);
		}
		throw new Error(message);
	}
	const tokens = (await response.json()) as GoogleDriveOAuthTokenResponse;
	return {
		...tokens,
		refresh_token: tokens.refresh_token || options.refreshToken
	};
}
