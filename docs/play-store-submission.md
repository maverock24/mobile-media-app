# Play Store submission pack

Drafted 2026-12-03 from the code at `6c1d87e`. This is what the app actually does, mapped onto
the answers Play asks for. It is not legal advice, and the console is the final authority: every
row marked **verify** is a judgement call that a reviewer can disagree with.

## What leaves the device

Read from the code, not from memory: `src/lib/google-drive.ts`, `src/routes/api/**`,
`WeatherView.svelte`, `RadioView.svelte`, and the RSS client.

| Destination | What is sent | Why | Stored off-device by anyone? |
|---|---|---|---|
| `www.googleapis.com`, `oauth2.googleapis.com`, `accounts.google.com` | OAuth token, Drive file ids, file bytes on upload or delete | the user's own Google Drive | Google holds the user's Drive; the developer has no server copy |
| the app's own origin (`mobile-media-app-maverock24.netlify.app`) | the feed URL or station search term being proxied | SvelteKit routes that proxy CORS hosts: `/api/podcast/{feed,search,lookup}`, `/api/radio/{search,now-playing}` | no database; Netlify processes requests as host and may retain standard logs |
| `itunes.apple.com` | podcast search terms | podcast discovery | Apple, as the API provider |
| `*.radio-browser.info` | radio search terms | radio directory | radio-browser, as the API provider |
| `geocoding-api.open-meteo.com`, `api.open-meteo.com` | the city name the user types, then its latitude and longitude | weather | Open-Meteo, as the API provider |
| arbitrary podcast and station hosts | the media request itself | playback | that host |

There is no analytics SDK, no ad SDK, no crash-reporting SDK, and no developer-operated backend
that stores user data. Everything the app remembers lives on the device: the library index,
playback positions, podcast subscriptions and progress, radio history, favourites, pairings,
settings, and up to twenty recent runtime errors.

The app reads the signed-in user's Google display name, email and photo
(`google-drive.ts:281`, shown at `LoginView.svelte:40-41`). It does not send them anywhere except
back to Google, and it does not persist them.

## 1. Privacy policy

Publish this at a stable HTTPS URL and paste that URL into the listing. The paragraph about Google
user data is required verbatim by the Google API Services User Data Policy for an app that requests
Drive scopes.

> **Media Hub privacy policy**
>
> Media Hub is a media player for audio you already own: local files on your device, podcasts,
> internet radio, and music in your own Google Drive. It has no accounts, no advertising and no
> analytics.
>
> **What stays on your device.** Your library index, playback positions, podcast subscriptions and
> progress, radio history, favourites, paired scenes, settings, and a short log of recent errors are
> stored locally on your device. Clearing the app's data or uninstalling it deletes all of it. The
> developer cannot read any of it.
>
> **What is sent, and to whom.** When you search for podcasts, the search text is sent to Apple's
> iTunes Search API. When you search for a radio station, the search text is sent to the
> radio-browser directory. When you use the weather screen, the city you type and its coordinates are
> sent to Open-Meteo. Podcast feeds and radio streams are fetched from the publishers that host them.
> These requests pass through a proxy hosted on Netlify so the app can reach hosts that do not allow
> direct browser access; the proxy does not store your data.
>
> **Google Drive.** Connecting Drive uses Google Sign-In and requests access to your Drive files. The
> app reads only what it needs to list and play your audio, and it writes only when you ask it to
> upload, move or delete a file. Media Hub's use and transfer of information received from Google
> APIs to any other app will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
> including the Limited Use requirements. You can revoke access at any time at
> [myaccount.google.com/permissions](https://myaccount.google.com/permissions).
>
> **Children.** Media Hub is not directed at children under 13.
>
> **Changes and contact.** Material changes to this policy will be published at this URL. Contact:
> <your contact address>.

## 2. Data safety form

Play asks per data type: collected, shared, processed ephemerally, required or optional, purpose,
encrypted in transit, deletable.

| Play data type | Answer | Why | Verify |
|---|---|---|---|
| Personal info, Name | Collected, optional, App functionality, encrypted, not shared | read from Google for the Drive connection | yes |
| Personal info, Email address | Collected, optional, App functionality, encrypted, not shared | same | yes |
| Location, Approximate location | Shared with a third party, optional, App functionality, encrypted | the city the user types, then its coordinates, go to Open-Meteo | yes |
| Files and docs | Collected, optional, App functionality, encrypted, not shared | Drive files the user opens; never copied to the developer | yes |
| App activity, In-app search history | Shared, optional, App functionality | podcast and radio search terms reach Apple and radio-browser | yes |
| App activity, Other actions | No | positions and history stay on the device | yes |
| Device or other IDs | No | nothing is collected | no |
| Everything else | No | | no |

"Data is encrypted in transit" is true for every request the app makes about the user. One honest
caveat: a podcast publisher or station may hand back a plain-HTTP media URL, which is why
`usesCleartextTraffic` is on, so a strict reading is "yes for user data, some third-party media may be
plain HTTP". Play's question is about the data you collect, which is the former.

Because nothing is stored on a developer server and there are no accounts, the deletion path is
"clearing the app's data or uninstalling removes everything", and the app does not need the
account-deletion declaration.

## 3. Foreground service declaration

Play asks for a declaration plus a short screen recording whenever an app declares a foreground
service type. Answer for `mediaPlayback`:

> Media Hub continues audio playback while the screen is off or the app is in the background, which is
> the core function of a music and podcast player. The service runs only while something is playing.
> It shows a media notification with play, pause, next and previous, exposes the same controls to the
> lock screen and to Android Auto, and holds a partial wake lock only for the duration of playback.

Record: start a track, press power to turn the screen off, wait ten seconds, then turn the screen on
and show the notification and lock-screen controls. Keep it under thirty seconds.

## 4. App access instructions

Reviewers need to reach the app's main feature without an account. Put this in the App access
section:

> No login is required. On first launch, open Music and tap the folder button to choose any folder
> containing audio files; local playback, the player, the MiniPlayer and the queue all work from
> there. Podcasts, Radio and Weather need no account. Google Drive is optional and only used if the
> reviewer connects a Google account, so the Drive feature does not need credentials to review the
> app.

If a reviewer insists on testing Drive, supply a dedicated test Google account in the App access
notes, never a personal one.

## 5. Content rating and audience

IARC questionnaire, from the code and the content it plays:

- Violence, sexuality, language, controlled substances, gambling: no.
- User-generated content: no. Podcasts, radio and the user's own files are third-party media the app
  plays, it hosts nothing, and it has no social features.
- Shares current location: no. The weather screen sends a city the user typed; the app never reads
  device location and requests no location permission (`AndroidManifest.xml`).
- Digital purchases: no.
- Ads: no.

Target audience: over-18 is the simplest truthful answer for a general media player with no content
controls; choosing 13+ or lower pulls the app into the Families policy, which wants content
moderation the app does not have.

## Publishing the policy

`src/routes/privacy/+page.svelte` renders the policy at
`https://mobile-media-app-maverock24.netlify.app/privacy`, prerendered to static HTML by
`src/routes/+layout.ts` (`prerender = true`), so the text is readable without JavaScript. Put that URL
in the listing.

Two things to change in that file before submitting: `CONTACT_EMAIL` is a placeholder, and that file
is the published source of truth, so keep it and the draft above in step if the data flows change.
