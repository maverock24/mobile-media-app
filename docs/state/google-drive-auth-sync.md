# Google Drive Auth – State Spec v1
> **Sources:** `src/lib/stores/googleDriveSession.svelte.ts` (255L), `src/lib/drive/driveSession.svelte.ts` (160L)
> **Authority:** code – one store owns persistence, one factory owns a token per deck; a deck's own token shadows the store while it is valid.
> **Initial:** `UNAUTHENTICATED`
> **Last reconciled:** 2026-12-31

> **Scope:** this spec covers the OAuth access-token lifecycle only. The appdata
> config sync described by the previous revision (`driveConfigSync.svelte.ts`,
> the `CONNECTED_*` states, conflict resolution, the offline save queue) was
> deleted in `cb2b5ae` ("feat: remove the Google Drive settings/podcast sync").
> Nothing in `src/` implements it and nothing replaced it: settings and podcasts
> now persist on-device only (see `docs/adr/0002-file-move-copy-delete.md`).
> The file name is unchanged because `src/lib/stores/googleDriveSession.svelte.ts:1`
> and `docs/state/_index.md` link to it.

Two layers cooperate, and only one of them persists:

- `googleDriveSession` (`src/lib/stores/googleDriveSession.svelte.ts`) is the single
  shared store and the persistence owner (`localStorage` key `google-drive-session`).
  It also holds `user`, `error`, `isAuthenticating`, `configured` and `clientId`.
- `driveSession` (`src/lib/drive/driveSession.svelte.ts`) is one instance per deck,
  built by `createDriveSession({ addToast, clientId })`. It holds its own
  `accessToken`, `expiresAt`, `user` and `error`, never touches `localStorage`
  itself, and writes back through `googleDriveSession` plus
  `googleDriveSession.persist()`.

The states below are conditions on `googleDriveSession`. A deck instance mirrors
them and can lag the store.

## States (4)

| # | State | Condition | Description |
|---|-------|-----------|-------------|
| 1 | `UNAUTHENTICATED` | `googleDriveSession.accessToken=='' && refreshToken==''` | No token in memory and none stored. Nothing was ever stored, or `persist()` dropped an entry with neither usable access nor a refresh token, or `signOut()` / an `invalid_grant` refresh cleared it. |
| 2 | `AUTHENTICATING` | `googleDriveSession.isAuthenticating==true` | `ensureAccessToken(interactive=true)` passed its `configured` guard and is awaiting the GIS popup (web), the Play Services dialog or the system-browser loopback flow (Android). On Android, `appSettings.googleDriveBrowserAuth==true` skips the Play Services dialog and forces the system-browser loopback flow even where Play Services are available. Only that call sets the flag. |
| 3 | `TOKEN_VALID` | `hasValidToken()==true && hasDriveDeleteScope()==true`, i.e. `accessToken!='' && Date.now() < expiresAt-60000` and `scope` includes `https://www.googleapis.com/auth/drive` | Usable token with more than the 60s safety margin left and the full drive scope delete needs. Every request path skips network work while this holds. |
| 4 | `TOKEN_STALE` | `(accessToken!='' || refreshToken!='') && (hasValidToken()==false || hasDriveDeleteScope()==false)` | A token or stored refresh token is present but the access token is inside the 60s margin, already past `expiresAt`, or missing the full drive scope; a refresh-only session (`accessToken==''`, `refreshToken!=''`) is also stale. Recovery is silent renewal when a refresh token is stored, else a stored unexpired session, the pending native authorisation, or a fresh interactive request. |

**Refresh-token condition:** `googleDriveSession.refreshToken!=''` means a refresh
token from the token endpoint response is stored in the same localStorage entry.
With one, a stale access token renews silently (T12); without one, silent renewal
is unavailable.

**Browser-auth override:** `appSettings.googleDriveBrowserAuth` (`localStorage` key
`app-settings`, default `false`) is a persisted Settings switch that applies only to
the Android branch of `requestGoogleDriveAccessToken`. When `true`, the Play
Services bridge is skipped and the browser Desktop-client loopback flow runs even
where Play Services exist; when `false`, Play Services run first and the browser
flow is used only when the bridge reports `unavailable`. The web GIS path ignores
the setting.

**Closed world:** `accessToken=='' && hasValidToken()==true` is invalid.
`isAuthenticating==true` with an empty `accessToken` is the normal first sign-in,
not a contradiction. The machine has no timer-driven state: neither module
schedules work.

## Transitions (14)

### Session store

| # | From | Event | Guard | To | Effects |
|---|------|-------|-------|----|---------|
| T1 | `UNAUTHENTICATED`, `TOKEN_STALE`, or a valid token lacking the drive scope | `ensureAccessToken(interactive=true)`, also reached through `signIn()` | `configured==true` | `AUTHENTICATING` | `refreshConfiguration()` and `hydrateFromStorage()` run first. `isAuthenticating=true`, then `requestGoogleDriveAccessToken({clientId, prompt: hasDriveDeleteScope() ? '' : 'consent'})`. |
| T2 | `AUTHENTICATING` | consent granted | — | `TOKEN_VALID` | `accessToken`, `expiresAt = Date.now()+Number(expires_in ?? 3600)*1000` and `scope` stored; `refreshToken` replaced when the response carries one, kept otherwise; `error=''`; `persist()` writes `localStorage`. `isAuthenticating=false` in the `finally`. |
| T3 | `AUTHENTICATING` | denied or network error | — | `TOKEN_STALE`, or `UNAUTHENTICATED` when no token was held | `error=formatGoogleDriveAuthError(error)`, returns `null`, `isAuthenticating=false`. A previously held `accessToken` and `refreshToken` are not cleared. |
| T4 | `TOKEN_VALID` | `ensureAccessToken(any)` | `hasValidToken()==true && hasDriveDeleteScope()==true` after `hydrateFromStorage()` | `TOKEN_VALID` (self-loop) | `refreshConfiguration()`, `hydrateFromStorage()`, `persist()`, returns the token. No network and no user prompt. |
| T5 | `UNAUTHENTICATED`, `TOKEN_STALE` | `hydrateFromStorage()` finds a stored session | stored `expiresAt > Date.now()` or stored `refreshToken!=''` | `TOKEN_VALID`, or `TOKEN_STALE` when under 60s remains or access is expired | `accessToken`, `expiresAt`, `refreshToken`, `scope` and `user` copied from `localStorage`. Pure read. |
| T6 | `UNAUTHENTICATED`, `TOKEN_STALE` | `ensureAccessToken(interactive=false)` | no usable stored session and no `refreshToken` | unchanged | Returns `null` without setting `error`. Callers read `null` as "no token available". |
| T7 | `TOKEN_VALID` | `ensureUser(force=true)` succeeds | `hasValidToken()==true` | `TOKEN_VALID` (self-loop) | `fetchGoogleDriveUser(accessToken)`, `user` set, `error=''`, `persist()`. Without `force` an existing `user` short-circuits the fetch. |
| T8 | `TOKEN_VALID` | `ensureUser()` request fails | — | `TOKEN_VALID` | `error=formatGoogleDriveAuthError(error)`, returns `null`. `user` and the token are untouched. |
| T9 | `TOKEN_VALID` | the 60s margin is crossed | — | `TOKEN_STALE` | `hasValidToken()` flips to false as the clock passes `expiresAt-60000`. Nothing runs until the next `ensureAccessToken(false)` or deck call; a stored refresh token then takes T12. |
| T10 | any | `signOut()` | — | `UNAUTHENTICATED` | `revokeGoogleDriveAccess(accessToken)` with failures swallowed, then `accessToken=''`, `refreshToken=''`, `expiresAt=0`, `scope=''`, `user=null`, `error=''`, `persist()`. Clearing the refresh token makes `persist()` remove the `localStorage` entry. |
| T11 | any | `setError(message)` | — | unchanged | `error=message`. Token, expiry and user are untouched. |
| T12 | `TOKEN_STALE` (or any state lacking a valid delete token) | `ensureAccessToken(interactive=false)` or `renewAccessToken()` | `refreshToken!=''`, refresh succeeds | `TOKEN_VALID` | `accessToken` and `expiresAt = Date.now()+Number(expires_in ?? 3600)*1000` updated, `refreshToken` replaced when the response carries one, `scope` kept from the previous value when the response omits it, `error=''`, `persist()`, returns the token. |
| T13 | `TOKEN_STALE` | renewal request fails without `invalid_grant` (network or 5xx) | `refreshToken!=''` | `TOKEN_STALE` | `error=formatGoogleDriveAuthError(error)`, returns `null`. `refreshToken` is kept; `accessToken` and `expiresAt` are unchanged; nothing is persisted or removed. |
| T14 | `TOKEN_STALE` | renewal fails with `invalid_grant` (HTTP 400/401 `GoogleDriveRefreshError`) | `refreshToken!=''` | `UNAUTHENTICATED` | `accessToken=''`, `refreshToken=''`, `expiresAt=0`, `scope=''`, `user=null`, `error=formatGoogleDriveAuthError(error)` (sign-in expired), `persist()` removes the `localStorage` entry, returns `null`. |

### Deck session (`driveSession.ensureDriveAccessToken`)

The order below is behaviour, not style: it is the order the view used before the
extraction, and each step only runs when the one before it did not answer.

| # | Step | Guard | Effects |
|---|------|-------|---------|
| D1 | deck token shortcut | `hasValidDriveToken()==true`, checked before any hydration | Returns the deck's own token. No store read, no network. |
| D2 | hydrate | `googleDriveSession.hydrateFromStorage()` then `googleDriveSession.hasValidToken() && googleDriveSession.hasDriveDeleteScope()` | `accessToken`, `expiresAt` and `user` copied into the deck, token returned. The store is not written to. |
| D3 | one-shot pending native authorisation | `consumePendingGoogleDriveAccessToken()` returns an `access_token` | Deck gets the token, `expiresAt = Date.now()+Number(expires_in ?? 3600)*1000`, `user` taken from the store, `error=''`. The store is written and `persist()`ed. |
| D4 | silent renewal | `googleDriveSession.refreshToken!=''` | Calls `googleDriveSession.renewAccessToken()` (T12-T14). Success: deck copies `accessToken`, `expiresAt` and `user` from the store, clears `error`, returns the token. Failure: `deck.error = googleDriveSession.error`, returns `null`; an interactive call also `addToast`s. |
| D5 | non-interactive stop | `interactive==false` | Returns `null`. `error` is left as it was. |
| D6 | interactive request | `requestGoogleDriveAccessToken({clientId, prompt: googleDriveSession.hasDriveDeleteScope() ? '' : 'consent'})` | Success: deck state set, store written (`accessToken`, `expiresAt`, `scope`, and `refreshToken` when the response carries one), `persist()`ed, token returned. Failure: `error=formatGoogleDriveAuthError(error)`, `addToast({message, type:'error'})`, returns `null`. |

Notes on D3, D4 and D6:

- D3 is Android-only. `consumePendingGoogleDriveAccessToken()` returns `null` off
  Android, and `consumePendingNativeGoogleDriveAccessToken` delegates to the
  plugin's `consumePendingAuthorizationResult`, which clears the stored result
  after reading it (`android/.../GoogleDriveNativePlugin.java:82`). A pending
  authorisation is therefore picked up once. A throw in this step is swallowed
  and the flow continues at D4.
- D4 runs only when Play Services produced no pending result and a refresh token
  is stored. The renewal failure is terminal for this call: it never falls through
  to the interactive request. A non-interactive failure is silent; an interactive
  failure surfaces the formatted error through `addToast` (T14 clears the store).
- D6 uses `prompt:'consent'` only when the stored scope lacks the full drive
  scope; otherwise it passes `''`, the same rule the store uses, which per the
  comment in `googleDriveSession.svelte.ts` shows sign-in UI only when it is
  needed rather than on every request.
- `driveSession` never reads `configured` and never sets `isAuthenticating`. The
  view guards on `googleDriveConfigured` and writes `driveSession.error` itself
  (`src/lib/components/views/Mp3PlayerView.svelte:247`, `:1276`). A successful
  D3, D4 or D6 clears `error`; D2 leaves it as it was.

## Invariants & forbidden transitions

- Silent refresh exists only through a stored `refreshToken`, and neither module
  schedules a timer or retries automatically. A stale token renews silently via
  `renewAccessToken()` (T12) when called by `ensureAccessToken(false)` or deck D4;
  without a refresh token it is recovered only by `hydrateFromStorage()` on an
  unexpired entry, the one-shot native consume, or an interactive request.
- `refreshToken` comes only from the token endpoint response
  (`GoogleDriveTokenResponse.refresh_token`); no writer invents or stamps one
  (`AGENTS.md:38`). It is stored in the same `google-drive-session` key.
  `signOut()` revokes the access token, which revokes its refresh token, and
  clears both. A failed renewal without `invalid_grant` keeps the refresh token
  and sets `error`; `invalid_grant` clears the session to `UNAUTHENTICATED` (T14).
- `persist()` removes the `google-drive-session` key only when there is no
  `refreshToken` and the access is unusable (`accessToken` empty, `expiresAt` 0,
  or `expiresAt <= Date.now()`). It keeps an entry whose access token is expired
  when a `refreshToken` is present.
- The two validity checks disagree on purpose. `hydrateFromStorage()` accepts a
  stored session while `expiresAt > Date.now()` or while `refreshToken != ''`,
  but `hasValidToken()` and `hasValidDriveToken()` both require the 60s margin,
  and `hasDriveDeleteScope()` gates the usable drive scope. A stored token with
  less than a minute left (or an expired access with a refresh token) hydrates
  and is still not valid.
- `hydrateFromStorage()` keeps the in-memory `user` when the stored entry has
  none (`stored.user ?? this.user`). Token paths write
  `accessToken`/`expiresAt`/`scope` and `refreshToken` (when the response carries
  one) back to the store but never `user`: the store's `user` is set by
  `hydrateFromStorage()`, `ensureUser()` or `signOut()` only, and a view sets the
  deck's copy after its own `fetchGoogleDriveUser()` call. Renewal keeps the
  previous `scope` when the response omits it so decks keep the delete scope.
- Two decks must be able to hold different tokens. `createDriveSession` is a
  factory rather than a singleton for that reason; a shared instance would let
  deck A's token answer for deck B and is forbidden.
- A deck's copy is authoritative for that deck while it is valid (D1). Signing in
  or out through `googleDriveSession` does not clear a deck's already-valid token.
  A caller that needs a fresh identity must recreate the deck session.
- `driveSession` and the modules it stands for must not import from
  `src/lib/components/`, and hold no UI state: an interactive failure reaches the
  user only through the injected `addToast`.
- `error` is per layer. `googleDriveSession.error` (shown by `LoginView`) and
  `driveSession.error` (shown per deck) are separate fields and are not synced.

---

## Diagram (for humans; LLMs may skip)

```mermaid
stateDiagram-v2
    [*] --> UNAUTHENTICATED

    UNAUTHENTICATED --> AUTHENTICATING: ensureAccessToken(interactive=true) / signIn()
    AUTHENTICATING --> TOKEN_VALID: consent granted, then persist()
    AUTHENTICATING --> UNAUTHENTICATED: denied or error, no prior token
    AUTHENTICATING --> TOKEN_STALE: denied or error, a token was already held

    TOKEN_STALE --> TOKEN_VALID: hydrateFromStorage() with over 60s left
    TOKEN_STALE --> TOKEN_VALID: renewAccessToken() succeeds
    TOKEN_STALE --> TOKEN_STALE: renewAccessToken() fails without invalid_grant
    TOKEN_STALE --> UNAUTHENTICATED: renewAccessToken() fails with invalid_grant
    TOKEN_STALE --> AUTHENTICATING: ensureAccessToken(interactive=true)
    TOKEN_VALID --> TOKEN_STALE: the 60s margin is crossed

    UNAUTHENTICATED --> UNAUTHENTICATED: signOut()
    TOKEN_VALID --> UNAUTHENTICATED: signOut()
    TOKEN_STALE --> UNAUTHENTICATED: signOut()
    AUTHENTICATING --> UNAUTHENTICATED: signOut()
```

```mermaid
flowchart TD
    A[ensureDriveAccessToken interactive] --> B{hasValidDriveToken}
    B -- yes --> Z[return the deck token]
    B -- no --> C[hydrateFromStorage, store has valid token]
    C -- yes --> Z
    C -- no --> D[consume pending native authorisation]
    D -- token --> E[store write-back and persist] --> Z
    D -- nothing --> R{refreshToken stored}
    R -- yes --> S[renewAccessToken]
    S -- token --> T[copy token, expiry, user] --> Z
    S -- error --> I
    R -- no --> F{interactive}
    F -- no --> G[return null]
    F -- yes --> H[requestGoogleDriveAccessToken]
    H -- token --> E
    H -- error --> I[set error, addToast if interactive, return null]
```
