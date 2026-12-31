// States: docs/state/google-drive-auth-sync.md — keep in sync
import {
	fetchGoogleDriveUser,
	getGoogleDriveClientId,
	GOOGLE_DRIVE_DELETE_SCOPE,
	isGoogleDriveConfigured,
	refreshGoogleDriveToken,
	requestGoogleDriveAccessToken,
	revokeGoogleDriveAccess,
	type GoogleDriveUser
} from '$lib/google-drive';
import { formatGoogleDriveAuthError } from '$lib/google-drive-auth-error';

const GOOGLE_DRIVE_SESSION_KEY = 'google-drive-session';

type StoredGoogleDriveSession = {
	accessToken?: string;
	refreshToken?: string;
	expiresAt?: number;
	scope?: string;
	user?: GoogleDriveUser | null;
};

function isInvalidGrantError(error: unknown): boolean {
	return typeof error === 'object' && error !== null
		&& (error as { invalidGrant?: unknown }).invalidGrant === true;
}

function readStoredSession(): StoredGoogleDriveSession {
	if (typeof localStorage === 'undefined') {
		return {};
	}

	try {
		const raw = localStorage.getItem(GOOGLE_DRIVE_SESSION_KEY);
		if (!raw) {
			return {};
		}

		const parsed = JSON.parse(raw) as StoredGoogleDriveSession;
		return {
			accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : '',
			refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : '',
			expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
			scope: typeof parsed.scope === 'string' ? parsed.scope : '',
			user: parsed.user ?? null
		};
	} catch {
		return {};
	}
}

function writeStoredSession(session: StoredGoogleDriveSession) {
	if (typeof localStorage === 'undefined') {
		return;
	}

	const hasRefreshToken = Boolean(session.refreshToken);
	const hasUsableAccess = Boolean(session.accessToken && session.expiresAt && session.expiresAt > Date.now());
	if (!hasRefreshToken && !hasUsableAccess) {
		localStorage.removeItem(GOOGLE_DRIVE_SESSION_KEY);
		return;
	}

	localStorage.setItem(GOOGLE_DRIVE_SESSION_KEY, JSON.stringify(session));
}

const storedSession = readStoredSession();

const formatDriveAuthError = formatGoogleDriveAuthError;

export const googleDriveSession = $state.raw({
	accessToken: storedSession.accessToken ?? '',
	refreshToken: storedSession.refreshToken ?? '',
	expiresAt: storedSession.expiresAt ?? 0,
	scope: storedSession.scope ?? '',
	user: storedSession.user ?? null,
	error: '',
	isAuthenticating: false,
	configured: isGoogleDriveConfigured(),
	clientId: getGoogleDriveClientId(),

	hasValidToken() {
		return this.accessToken.length > 0 && Date.now() < this.expiresAt - 60_000;
	},

	/** True when the current token carries the full drive scope that delete needs. */
	hasDriveDeleteScope() {
		return this.scope.split(/\s+/).includes(GOOGLE_DRIVE_DELETE_SCOPE);
	},

	refreshConfiguration() {
		this.clientId = getGoogleDriveClientId();
		this.configured = isGoogleDriveConfigured();
	},

	hydrateFromStorage() {
		const stored = readStoredSession();
		const storedAccessUsable = Boolean(stored.accessToken && stored.expiresAt && stored.expiresAt > Date.now());
		if (!storedAccessUsable && !stored.refreshToken) {
			return;
		}

		this.accessToken = stored.accessToken ?? '';
		this.expiresAt = stored.expiresAt ?? 0;
		this.refreshToken = stored.refreshToken ?? '';
		this.scope = stored.scope ?? this.scope;
		this.user = stored.user ?? this.user;
	},

	persist() {
		writeStoredSession({
			accessToken: this.accessToken,
			refreshToken: this.refreshToken,
			expiresAt: this.expiresAt,
			scope: this.scope,
			user: this.user
		});
	},

	async renewAccessToken(): Promise<string | null> {
		this.hydrateFromStorage();

		if (!this.refreshToken) {
			return null;
		}

		try {
			const response = await refreshGoogleDriveToken(this.refreshToken);
			this.accessToken = response.access_token;
			this.expiresAt = Date.now() + Number(response.expires_in ?? 3600) * 1000;
			this.scope = response.scope || this.scope;
			if (response.refresh_token) {
				this.refreshToken = response.refresh_token;
			}
			this.error = '';
			this.persist();
			return this.accessToken;
		} catch (error) {
			if (isInvalidGrantError(error)) {
				this.accessToken = '';
				this.refreshToken = '';
				this.expiresAt = 0;
				this.scope = '';
				this.user = null;
				this.persist();
				this.error = formatDriveAuthError(error);
				return null;
			}

			this.error = formatDriveAuthError(error);
			return null;
		}
	},

	async ensureUser(force = false): Promise<GoogleDriveUser | null> {
		this.hydrateFromStorage();

		if (!this.hasValidToken()) {
			return null;
		}

		if (this.user && !force) {
			return this.user;
		}

		try {
			this.user = await fetchGoogleDriveUser(this.accessToken);
			this.error = '';
			this.persist();
			return this.user;
		} catch (error) {
			this.error = formatDriveAuthError(error);
			return null;
		}
	},

	async ensureAccessToken(interactive = false): Promise<string | null> {
		this.refreshConfiguration();
		this.hydrateFromStorage();

		if (this.hasValidToken() && this.hasDriveDeleteScope()) {
			this.persist();
			return this.accessToken;
		}

		// A token granted before the full drive scope existed cannot delete files.
		// Fall through to an interactive request that re-consents.
		if (!interactive) {
			if (this.refreshToken) {
				return await this.renewAccessToken();
			}
			return null;
		}

		if (!this.configured) {
			this.error = 'Google Drive is not configured. Add PUBLIC_GOOGLE_CLIENT_ID to enable sign-in.';
			return null;
		}

		this.isAuthenticating = true;

		try {
			const response = await requestGoogleDriveAccessToken({
				clientId: this.clientId,
				// The full drive scope needs an explicit consent screen; reuse a
				// token that already carries it silently.
				prompt: this.hasDriveDeleteScope() ? '' : 'consent'
			});

			this.accessToken = response.access_token;
			this.expiresAt = Date.now() + Number(response.expires_in ?? 3600) * 1000;
			this.scope = response.scope ?? '';
			if (response.refresh_token) {
				this.refreshToken = response.refresh_token;
			}
			this.error = '';
			this.persist();
			return this.accessToken;
		} catch (error) {
			this.error = formatDriveAuthError(error);
			return null;
		} finally {
			this.isAuthenticating = false;
		}
	},

	async signIn(): Promise<boolean> {
		const token = await this.ensureAccessToken(true);
		if (!token) {
			return false;
		}

		return Boolean(await this.ensureUser(true));
	},

	async signOut() {
		try {
			await revokeGoogleDriveAccess(this.accessToken);
		} catch {
			// Ignore revoke failures and clear session state regardless.
		}

		this.accessToken = '';
		this.refreshToken = '';
		this.expiresAt = 0;
		this.scope = '';
		this.user = null;
		this.error = '';
		this.persist();
	},

	setError(message: string) {
		this.error = message;
	}
});