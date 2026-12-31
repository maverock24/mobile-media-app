import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeGoogleDriveAuthOptions {
	interactive?: boolean;
	scopes: string[];
}

export interface NativeGoogleDriveAuthAvailableResult {
	unavailable?: false;
	accessToken: string;
	expiresIn?: number;
	grantedScopes?: string[];
}

export interface NativeGoogleDriveAuthUnavailableResult {
	unavailable: true;
}

export type NativeGoogleDriveAuthResult =
	| NativeGoogleDriveAuthAvailableResult
	| NativeGoogleDriveAuthUnavailableResult;

interface NativeGoogleDrivePendingAuthResult {
	accessToken?: string;
	expiresIn?: number;
	grantedScopes?: string[];
}

interface GoogleDriveNativePlugin {
	authorize(options: NativeGoogleDriveAuthOptions): Promise<NativeGoogleDriveAuthResult>;
	consumePendingAuthorizationResult(): Promise<NativeGoogleDrivePendingAuthResult>;
}

export interface NativeGoogleDriveBrowserAuthOptions {
	clientId: string;
	scopes: string[];
	codeChallenge: string;
	state: string;
}

export interface NativeGoogleDriveBrowserAuthResult {
	code: string;
	redirectUri: string;
}

export interface GoogleDriveBrowserAuthPlugin {
	authorize(options: NativeGoogleDriveBrowserAuthOptions): Promise<NativeGoogleDriveBrowserAuthResult>;
}

const GoogleDriveNative = registerPlugin<GoogleDriveNativePlugin>('GoogleDriveNative');
const GoogleDriveBrowserAuth = registerPlugin<GoogleDriveBrowserAuthPlugin>('GoogleDriveBrowserAuth');

export function isNativeGoogleDriveAuthAvailable(): boolean {
	return Capacitor.getPlatform() === 'android';
}

export async function requestNativeGoogleDriveAccessToken(
	options: NativeGoogleDriveAuthOptions
): Promise<NativeGoogleDriveAuthResult> {
	if (!isNativeGoogleDriveAuthAvailable()) {
		throw new Error('Native Google Drive authorization is only available on Android.');
	}

	const response = await GoogleDriveNative.authorize(options);
	void GoogleDriveNative.consumePendingAuthorizationResult().catch(() => undefined);
	return response;
}

export async function requestNativeGoogleDriveBrowserAuthorization(
	options: NativeGoogleDriveBrowserAuthOptions
): Promise<NativeGoogleDriveBrowserAuthResult> {
	if (!isNativeGoogleDriveAuthAvailable()) {
		throw new Error('Native Google Drive browser authorization is only available on Android.');
	}

	return await GoogleDriveBrowserAuth.authorize(options);
}

export async function consumePendingNativeGoogleDriveAccessToken(): Promise<NativeGoogleDriveAuthAvailableResult | null> {
	if (!isNativeGoogleDriveAuthAvailable()) {
		return null;
	}

	const response = await GoogleDriveNative.consumePendingAuthorizationResult();
	if (!response?.accessToken) {
		return null;
	}

	return {
		accessToken: response.accessToken,
		expiresIn: response.expiresIn,
		grantedScopes: response.grantedScopes,
	};
}