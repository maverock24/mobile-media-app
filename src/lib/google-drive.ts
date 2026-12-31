import { PUBLIC_GOOGLE_CLIENT_ID, PUBLIC_GOOGLE_DESKTOP_CLIENT_ID } from '$env/static/public';
import {
	consumePendingNativeGoogleDriveAccessToken,
	isNativeGoogleDriveAuthAvailable,
	requestNativeGoogleDriveAccessToken,
	requestNativeGoogleDriveBrowserAuthorization
} from '$lib/google-drive-native';
import { appSettings } from '$lib/stores/settings.svelte';
import {
	base64UrlEncode,
	createPkcePair,
	exchangeGoogleDriveAuthorizationCode,
	refreshGoogleDriveAccessToken
} from '$lib/google-drive-oauth';

const GOOGLE_IDENTITY_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const GOOGLE_DRIVE_WRITE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/**
 * Full Drive access, needed to delete files the app only listed. The narrower
 * `drive.readonly` + `drive.file` pair cannot delete a file the app did not
 * create or open, so a delete returned 403. This is a restricted scope: the
 * user re-consents, and public distribution needs Google verification.
 */
export const GOOGLE_DRIVE_DELETE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const GOOGLE_DRIVE_AUTH_SCOPE = GOOGLE_DRIVE_DELETE_SCOPE;

export interface GoogleDriveTokenResponse {
	access_token: string;
	expires_in?: number;
	refresh_token?: string;
	error?: string;
	error_description?: string;
	scope?: string;
	token_type?: string;
}

export interface GoogleDriveUser {
	displayName: string;
	emailAddress: string;
	photoLink?: string;
}

export interface GoogleDriveFile {
	id: string;
	name: string;
	mimeType: string;
	fileExtension?: string;
	modifiedTime?: string;
	size?: string;
	webViewLink?: string;
	/** Relative path within the selected root folder, e.g. "Rock/song.mp3". Set during BFS. */
	relativePath?: string;
}

export interface GoogleDriveFolder {
	id: string;
	name: string;
	mimeType: string;
	webViewLink?: string;
}

const GOOGLE_DRIVE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

let scriptPromise: Promise<void> | null = null;

function resetGoogleIdentityScriptLoad() {
	scriptPromise = null;
	const existing = document.querySelector<HTMLScriptElement>(`script[src="${GOOGLE_IDENTITY_SCRIPT_SRC}"]`);
	if (existing && !window.google?.accounts?.oauth2) {
		existing.remove();
	}
}

function ensureBrowser() {
	if (typeof window === 'undefined' || typeof document === 'undefined') {
		throw new Error('Google Drive is only available in the browser.');
	}
}

function buildGoogleApiUrl(path: string, searchParams?: URLSearchParams): string {
	const query = searchParams && searchParams.toString().length > 0 ? `?${searchParams.toString()}` : '';
	return `https://www.googleapis.com${path}${query}`;
}

function escapeDriveQueryValue(value: string): string {
	return value.replace(/'/g, "\\'");
}

async function googleApiFetch<T>(
	path: string,
	accessToken: string,
	searchParams?: URLSearchParams,
	requestInit?: RequestInit
): Promise<T> {
	const MAX_RETRIES = 3;
	for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
		const response = await fetch(buildGoogleApiUrl(path, searchParams), {
			...requestInit,
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: 'application/json',
				...(requestInit?.headers ?? {})
			}
		});

		if (response.status === 429 || response.status === 403) {
			if (attempt < MAX_RETRIES) {
				const delay = Math.min(2 ** attempt * 1000, 30_000);
				await new Promise(r => setTimeout(r, delay));
				continue;
			}
		}

		if (!response.ok) {
			const message = await response.text().catch(() => '');
			throw new Error(message || `Google API request failed with ${response.status}`);
		}

		return (await response.json()) as T;
	}

	throw new Error('Google API request failed after retries');
}

/**
 * Trash a Drive file. Trashing is reversible and returns the file JSON, so it
 * can go through googleApiFetch (a hard DELETE returns 204 with no body).
 */
export async function deleteGoogleDriveFile(accessToken: string, fileId: string): Promise<void> {
	const normalized = fileId.trim();
	if (!normalized) throw new Error('Missing Google Drive file id.');
	await googleApiFetch<GoogleDriveFile>(
		`/drive/v3/files/${encodeURIComponent(normalized)}`,
		accessToken,
		undefined,
		{
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ trashed: true })
		}
	);
}

export function isGoogleDriveConfigured(): boolean {
	if (isNativeGoogleDriveAuthAvailable()) {
		return true;
	}

	return Boolean(getGoogleDriveClientId());
}

export function getGoogleDriveClientId(): string {
	const runtimeClientId = typeof window !== 'undefined' ? window.__GOOGLE_CLIENT_ID__?.trim() : '';
	return runtimeClientId || PUBLIC_GOOGLE_CLIENT_ID?.trim() || '';
}

export function getGoogleDriveDesktopClientId(): string {
	const runtimeClientId = typeof window !== 'undefined' ? window.__GOOGLE_DESKTOP_CLIENT_ID__?.trim() : '';
	return runtimeClientId || PUBLIC_GOOGLE_DESKTOP_CLIENT_ID?.trim() || '';
}

function createOAuthState(): string {
	const bytes = new Uint8Array(16);
	globalThis.crypto.getRandomValues(bytes);
	return base64UrlEncode(bytes);
}

async function requestAndroidBrowserGoogleDriveAccessToken(scope: string): Promise<GoogleDriveTokenResponse> {
	const clientId = getGoogleDriveDesktopClientId();
	if (!clientId) {
		throw new Error('PUBLIC_GOOGLE_DESKTOP_CLIENT_ID is not configured.');
	}

	const pkce = await createPkcePair();
	const state = createOAuthState();
	const { code, redirectUri } = await requestNativeGoogleDriveBrowserAuthorization({
		clientId,
		scopes: scope.split(/\s+/).filter(Boolean),
		codeChallenge: pkce.challenge,
		state
	});
	const tokens = await exchangeGoogleDriveAuthorizationCode({
		code,
		clientId,
		redirectUri,
		codeVerifier: pkce.verifier
	});

	return {
		access_token: tokens.access_token,
		expires_in: tokens.expires_in,
		refresh_token: tokens.refresh_token,
		scope: tokens.scope || scope,
		token_type: tokens.token_type ?? 'Bearer'
	};
}

export async function loadGoogleIdentityScript(): Promise<void> {
	ensureBrowser();

	if (window.google?.accounts?.oauth2) {
		return;
	}

	if (!scriptPromise) {
		scriptPromise = new Promise<void>((resolve, reject) => {
			const existing = document.querySelector<HTMLScriptElement>(`script[src="${GOOGLE_IDENTITY_SCRIPT_SRC}"]`);
			const handleError = () => {
				resetGoogleIdentityScriptLoad();
				reject(new Error('Unable to load Google Identity Services.'));
			};

			if (existing) {
				existing.addEventListener('load', () => resolve(), { once: true });
				existing.addEventListener('error', handleError, {
					once: true
				});
				return;
			}

			const script = document.createElement('script');
			script.src = GOOGLE_IDENTITY_SCRIPT_SRC;
			script.async = true;
			script.defer = true;
			script.onload = () => resolve();
			script.onerror = handleError;
			document.head.appendChild(script);
		});
	}

	return scriptPromise;
}

export async function requestGoogleDriveAccessToken(options?: {
	clientId?: string;
	prompt?: string;
	scope?: string;
}): Promise<GoogleDriveTokenResponse> {
	const scope = options?.scope?.trim() || GOOGLE_DRIVE_AUTH_SCOPE;
	if (isNativeGoogleDriveAuthAvailable()) {
		if (appSettings.googleDriveBrowserAuth) {
			return await requestAndroidBrowserGoogleDriveAccessToken(scope);
		}

		const response = await requestNativeGoogleDriveAccessToken({
			interactive: options?.prompt !== 'none',
			scopes: scope.split(/\s+/).filter(Boolean)
		});

		if (response.unavailable === true) {
			return await requestAndroidBrowserGoogleDriveAccessToken(scope);
		}

		return {
			access_token: response.accessToken,
			expires_in: response.expiresIn ?? 3600,
			scope: response.grantedScopes?.join(' ') || scope,
			token_type: 'Bearer'
		};
	}

	const clientId = options?.clientId?.trim() || getGoogleDriveClientId();

	if (!clientId) {
		throw new Error('PUBLIC_GOOGLE_CLIENT_ID is not configured.');
	}

	await loadGoogleIdentityScript();

	return await new Promise<GoogleDriveTokenResponse>((resolve, reject) => {
		const tokenClient = window.google?.accounts?.oauth2.initTokenClient({
			client_id: clientId,
			scope,
			callback: (response) => {
				if (!response?.access_token || response.error) {
					reject(new Error(response?.error_description || response?.error || 'Unable to authorize Google Drive access.'));
					return;
				}

				resolve({
					access_token: response.access_token,
					expires_in: response.expires_in,
					error: response.error,
					error_description: response.error_description,
					scope: response.scope,
					token_type: response.token_type,
				});
			},
			error_callback: (error) => {
				reject(new Error(error.type || 'Google authentication was interrupted.'));
			}
		});

		if (!tokenClient) {
			reject(new Error('Google Identity Services is unavailable.'));
			return;
		}

		tokenClient.requestAccessToken({ prompt: options?.prompt ?? '' });
	});
}

export async function refreshGoogleDriveToken(refreshToken: string): Promise<GoogleDriveTokenResponse> {
	const clientId = getGoogleDriveDesktopClientId();
	if (!clientId) {
		throw new Error('PUBLIC_GOOGLE_DESKTOP_CLIENT_ID is not configured.');
	}

	const tokens = await refreshGoogleDriveAccessToken({ refreshToken, clientId });
	return {
		access_token: tokens.access_token,
		expires_in: tokens.expires_in,
		refresh_token: tokens.refresh_token ?? refreshToken,
		scope: tokens.scope,
		token_type: tokens.token_type ?? 'Bearer'
	};
}

export async function consumePendingGoogleDriveAccessToken(): Promise<GoogleDriveTokenResponse | null> {
	if (!isNativeGoogleDriveAuthAvailable()) {
		return null;
	}

	const response = await consumePendingNativeGoogleDriveAccessToken();
	if (!response) {
		return null;
	}

	return {
		access_token: response.accessToken,
		expires_in: response.expiresIn ?? 3600,
		scope: response.grantedScopes?.join(' ') || GOOGLE_DRIVE_AUTH_SCOPE,
		token_type: 'Bearer'
	};
}

export async function revokeGoogleDriveAccess(accessToken: string): Promise<void> {
	if (!accessToken) {
		return;
	}

	await fetch('https://oauth2.googleapis.com/revoke', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body: new URLSearchParams({ token: accessToken })
	}).catch(() => undefined);
}

export async function fetchGoogleDriveUser(accessToken: string): Promise<GoogleDriveUser> {
	const response = await googleApiFetch<{ user: GoogleDriveUser }>('/drive/v3/about', accessToken, new URLSearchParams({
		fields: 'user(displayName,emailAddress,photoLink)'
	}));

	return response.user;
}

export async function fetchGoogleDriveFolder(accessToken: string, folderId: string): Promise<GoogleDriveFolder> {
	const normalizedFolderId = folderId.trim();
	if (!normalizedFolderId) {
		throw new Error('Google Drive folder ID is required.');
	}

	return await googleApiFetch<GoogleDriveFolder>(`/drive/v3/files/${normalizedFolderId}`, accessToken, new URLSearchParams({
		fields: 'id,name,mimeType,webViewLink'
	}));
}

export async function listGoogleDriveFolders(
	accessToken: string,
	parentId?: string
): Promise<GoogleDriveFolder[]> {
	const parent = parentId?.trim() || 'root';
	const response = await googleApiFetch<{ files?: GoogleDriveFolder[] }>(
		'/drive/v3/files',
		accessToken,
		new URLSearchParams({
			q: `trashed = false and mimeType = '${GOOGLE_DRIVE_FOLDER_MIME_TYPE}' and '${parent}' in parents`,
			fields: 'files(id,name,mimeType,webViewLink)',
			pageSize: '100',
			orderBy: 'name',
			spaces: 'drive'
		})
	);
	return response.files ?? [];
}

export async function checkFolderHasSubfolders(accessToken: string, folderId: string): Promise<boolean> {
	const response = await googleApiFetch<{ files?: { id: string }[] }>(
		'/drive/v3/files',
		accessToken,
		new URLSearchParams({
			q: `trashed = false and mimeType = '${GOOGLE_DRIVE_FOLDER_MIME_TYPE}' and '${folderId}' in parents`,
			fields: 'files(id)',
			pageSize: '1',
			spaces: 'drive'
		})
	);
	return (response.files?.length ?? 0) > 0;
}

export async function findGoogleDriveFolderByName(
	accessToken: string,
	name: string,
	parentId?: string
): Promise<GoogleDriveFolder | null> {
	const normalizedName = name.trim();
	if (!normalizedName) {
		throw new Error('Google Drive folder name is required.');
	}

	const parent = parentId?.trim() || 'root';
	const response = await googleApiFetch<{ files?: GoogleDriveFolder[] }>(
		'/drive/v3/files',
		accessToken,
		new URLSearchParams({
			q: `trashed = false and mimeType = '${GOOGLE_DRIVE_FOLDER_MIME_TYPE}' and name = '${escapeDriveQueryValue(normalizedName)}' and '${parent}' in parents`,
			fields: 'files(id,name,mimeType,webViewLink)',
			pageSize: '1',
			spaces: 'drive'
		})
	);

	return response.files?.[0] ?? null;
}

export async function ensureGoogleDriveFolder(
	accessToken: string,
	name: string,
	parentId?: string
): Promise<GoogleDriveFolder> {
	const existing = await findGoogleDriveFolderByName(accessToken, name, parentId);
	if (existing) {
		return existing;
	}

	return await googleApiFetch<GoogleDriveFolder>(
		'/drive/v3/files',
		accessToken,
		new URLSearchParams({ fields: 'id,name,mimeType,webViewLink' }),
		{
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				name,
				mimeType: GOOGLE_DRIVE_FOLDER_MIME_TYPE,
				parents: [parentId?.trim() || 'root']
			})
		}
	);
}

export async function findGoogleDriveFileByName(
	accessToken: string,
	name: string,
	parentId: string
): Promise<GoogleDriveFile | null> {
	const normalizedName = name.trim();
	const normalizedParentId = parentId.trim();
	if (!normalizedName || !normalizedParentId) {
		throw new Error('Google Drive file lookup requires a file name and parent folder.');
	}

	const response = await googleApiFetch<{ files?: GoogleDriveFile[] }>(
		'/drive/v3/files',
		accessToken,
		new URLSearchParams({
			q: `trashed = false and name = '${escapeDriveQueryValue(normalizedName)}' and '${normalizedParentId}' in parents`,
			fields: 'files(id,name,mimeType,fileExtension,modifiedTime,size,webViewLink)',
			pageSize: '1',
			spaces: 'drive'
		})
	);

	return response.files?.[0] ?? null;
}

function buildMultipartJsonBody(metadata: object, jsonContent: string, boundary: string): Blob {
	const metaPart =
		`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
		JSON.stringify(metadata) +
		`\r\n`;
	const dataPart =
		`--${boundary}\r\nContent-Type: application/json\r\n\r\n` +
		jsonContent +
		`\r\n--${boundary}--`;
	return new Blob([metaPart + dataPart], {
		type: `multipart/related; boundary="${boundary}"`
	});
}

export async function uploadGoogleDriveJsonFile<T>(options: {
	accessToken: string;
	parentId: string;
	fileName: string;
	content: T;
}): Promise<GoogleDriveFile> {
	const existing = await findGoogleDriveFileByName(options.accessToken, options.fileName, options.parentId);
	const boundary = `MediaHubBoundary${Math.random().toString(36).slice(2)}`;
	const body = buildMultipartJsonBody(
		{
			name: options.fileName,
			parents: [options.parentId]
		},
		JSON.stringify(options.content, null, 2),
		boundary
	);

	if (existing) {
		return await googleApiFetch<GoogleDriveFile>(
			`/upload/drive/v3/files/${existing.id}`,
			options.accessToken,
			new URLSearchParams({
				uploadType: 'multipart',
				fields: 'id,name,mimeType,fileExtension,modifiedTime,size,webViewLink'
			}),
			{
				method: 'PATCH',
				body
			}
		);
	}

	return await googleApiFetch<GoogleDriveFile>(
		'/upload/drive/v3/files',
		options.accessToken,
		new URLSearchParams({
			uploadType: 'multipart',
			fields: 'id,name,mimeType,fileExtension,modifiedTime,size,webViewLink'
		}),
		{
			method: 'POST',
			body
		}
	);
}

export async function downloadGoogleDriveJsonFile<T>(accessToken: string, fileId: string): Promise<T> {
	const normalizedFileId = fileId.trim();
	if (!normalizedFileId) {
		throw new Error('Google Drive file ID is required.');
	}

	const response = await fetch(`https://www.googleapis.com/drive/v3/files/${normalizedFileId}?alt=media`, {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			Accept: 'application/json'
		}
	});

	if (!response.ok) {
		const message = await response.text().catch(() => '');
		throw new Error(message || `Google API request failed with ${response.status}`);
	}

	return (await response.json()) as T;
}

import { isSupportedAudioFile, isSupportedAudioMime } from '$lib/models/music';

function isAudioFile(file: GoogleDriveFile): boolean {
	return isSupportedAudioFile(file.name) || isSupportedAudioMime(file.mimeType);
}

async function fetchMp3FilesInFolder(accessToken: string, folderId: string): Promise<GoogleDriveFile[]> {
	const files: GoogleDriveFile[] = [];
	let pageToken = '';
	do {
		const searchParams = new URLSearchParams({
			q: `trashed = false and '${folderId}' in parents and mimeType contains 'audio/'`,
			fields: 'nextPageToken,files(id,name,mimeType,fileExtension,modifiedTime,size,webViewLink)',
			pageSize: '200',
			spaces: 'drive',
			orderBy: 'name_natural'
		});
		if (pageToken) searchParams.set('pageToken', pageToken);
		const response = await googleApiFetch<{ nextPageToken?: string; files?: GoogleDriveFile[] }>(
			'/drive/v3/files', accessToken, searchParams
		);
		files.push(...(response.files ?? []).filter(isAudioFile));
		pageToken = response.nextPageToken ?? '';
	} while (pageToken);
	return files;
}

async function fetchSubfolderEntries(accessToken: string, folderId: string): Promise<{ id: string; name: string }[]> {
	const entries: { id: string; name: string }[] = [];
	let pageToken = '';
	do {
		const searchParams = new URLSearchParams({
			q: `trashed = false and mimeType = 'application/vnd.google-apps.folder' and '${folderId}' in parents`,
			fields: 'nextPageToken,files(id,name)',
			pageSize: '100',
			spaces: 'drive'
		});
		if (pageToken) searchParams.set('pageToken', pageToken);
		const response = await googleApiFetch<{ nextPageToken?: string; files?: { id: string; name: string }[] }>(
			'/drive/v3/files', accessToken, searchParams
		);
		entries.push(...(response.files ?? []));
		pageToken = response.nextPageToken ?? '';
	} while (pageToken);
	return entries;
}

export type DriveScanBatch = {
	files: GoogleDriveFile[];
	foldersScanned: number;
	foldersQueued: number;
};

// Number of Drive folders fetched concurrently during BFS traversal.
const DRIVE_SCAN_CONCURRENCY = 3;

/**
 * Streams MP3 files from a Google Drive folder tree using concurrent BFS.
 * Yields batches as each round of folders is scanned so the UI can update progressively.
 */
export async function* streamGoogleDriveMp3Files(
	accessToken: string,
	options?: { folderId?: string; signal?: AbortSignal }
): AsyncGenerator<DriveScanBatch> {
	const rootFolderId = options?.folderId?.trim();
	const signal = options?.signal;

	if (!rootFolderId) {
		// No folder filter: flat search of entire Drive, yield page by page
		let pageToken = '';
		do {
			if (signal?.aborted) return;
			const searchParams = new URLSearchParams({
				q: "trashed = false and mimeType contains 'audio/'",
				fields: 'nextPageToken,files(id,name,mimeType,fileExtension,modifiedTime,size,webViewLink)',
				pageSize: '200',
				spaces: 'drive',
				orderBy: 'name_natural'
			});
			if (pageToken) searchParams.set('pageToken', pageToken);
			const response = await googleApiFetch<{ nextPageToken?: string; files?: GoogleDriveFile[] }>(
				'/drive/v3/files', accessToken, searchParams
			);
			const batch = (response.files ?? []).filter(isAudioFile);
			pageToken = response.nextPageToken ?? '';
			yield { files: batch, foldersScanned: 1, foldersQueued: pageToken ? 1 : 0 };
		} while (pageToken);
		return;
	}

	// Concurrent BFS: process up to DRIVE_SCAN_CONCURRENCY folders simultaneously per round.
	type QueueEntry = { id: string; path: string[] };
	const pending: QueueEntry[] = [{ id: rootFolderId, path: [] }];
	let foldersScanned = 0;

	while (pending.length > 0) {
		if (signal?.aborted) return;

		// Take up to CONCURRENCY folders from the front of the queue
		const round = pending.splice(0, DRIVE_SCAN_CONCURRENCY);

		const results = await Promise.all(
			round.map(({ id, path }) =>
				Promise.all([
					fetchMp3FilesInFolder(accessToken, id),
					fetchSubfolderEntries(accessToken, id)
				]).then(([files, subfolders]) => ({ path, files, subfolders }))
			)
		);

		const batchFiles: GoogleDriveFile[] = [];
		for (const { path, files, subfolders } of results) {
			for (const file of files) {
				file.relativePath = path.length > 0 ? [...path, file.name].join('/') : file.name;
			}
			batchFiles.push(...files);
			foldersScanned++;
			for (const sub of subfolders) {
				pending.push({ id: sub.id, path: [...path, sub.name] });
			}
		}

		yield { files: batchFiles, foldersScanned, foldersQueued: pending.length };
	}
}

export async function listGoogleDriveMp3Files(
	accessToken: string,
	options?: { folderId?: string }
): Promise<GoogleDriveFile[]> {
	const all: GoogleDriveFile[] = [];
	for await (const batch of streamGoogleDriveMp3Files(accessToken, options)) {
		all.push(...batch.files);
	}
	return all;
}

export async function downloadGoogleDriveFile(options: {
	accessToken: string;
	fileId: string;
	fileName: string;
	mimeType?: string;
	modifiedAt?: number;
	onProgress?: (loaded: number, total: number) => void;
}): Promise<File> {
	const response = await fetch(`https://www.googleapis.com/drive/v3/files/${options.fileId}?alt=media`, {
		headers: {
			Authorization: `Bearer ${options.accessToken}`
		}
	});

	if (!response.ok) {
		const message = await response.text().catch(() => '');
		throw new Error(message || `Unable to download Google Drive file (${response.status}).`);
	}

	const contentLength = Number(response.headers.get('Content-Length') ?? 0);
	const contentType = response.headers.get('Content-Type') ?? options.mimeType ?? 'audio/mpeg';

	// Stream the response body so we can report progress for large files.
	if (response.body && options.onProgress) {
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let loaded = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value) {
				chunks.push(value);
				loaded += value.byteLength;
				options.onProgress(loaded, contentLength || loaded);
			}
		}
		const blob = new Blob(chunks as unknown as BlobPart[], { type: contentType });
		options.onProgress(loaded, contentLength || loaded);
		return new File([blob], options.fileName, {
			type: options.mimeType ?? blob.type ?? 'audio/mpeg',
			lastModified: options.modifiedAt ?? Date.now()
		});
	}

	const blob = await response.blob();
	options.onProgress?.(blob.size, contentLength || blob.size);
	return new File([blob], options.fileName, {
		type: options.mimeType ?? blob.type ?? 'audio/mpeg',
		lastModified: options.modifiedAt ?? Date.now()
	});
}

/** Upload a raw file to Google Drive via multipart upload. */
export async function uploadGoogleDriveFile(options: {
	accessToken: string;
	parentFolderId: string;
	fileName: string;
	blob: Blob;
	mimeType?: string;
}): Promise<{ id: string; name: string }> {
	const boundary = '-------' + Math.random().toString(36).slice(2);
	const metadata = JSON.stringify({
		name: options.fileName,
		parents: [options.parentFolderId],
		mimeType: options.mimeType ?? 'audio/mpeg',
	});

	const body = [
		`--${boundary}`,
		'Content-Type: application/json; charset=UTF-8',
		'',
		metadata,
		`--${boundary}`,
		`Content-Type: ${options.mimeType ?? 'audio/mpeg'}`,
		'',
		'',
	].join('\r\n');

	const preamble = new TextEncoder().encode(body);
	const trailer = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
	const fileData = new Uint8Array(await options.blob.arrayBuffer());

	const payload = new Uint8Array(preamble.length + fileData.length + trailer.length);
	payload.set(preamble, 0);
	payload.set(fileData, preamble.length);
	payload.set(trailer, preamble.length + fileData.length);

	const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${options.accessToken}`,
			'Content-Type': `multipart/related; boundary=${boundary}`,
		},
		body: payload,
	});

	if (!response.ok) {
		const message = await response.text().catch(() => '');
		throw new Error(message || `Upload failed (${response.status}).`);
	}

	const result = await response.json() as { id: string; name: string };
	return result;
}