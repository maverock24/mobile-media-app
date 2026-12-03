# Play Store readiness

Written 2026-12-03, against the tree at `035c218`. Every code claim carries a `file:line`
and was checked here. Store-policy items are marked **confirm at upload**, because the
Play Console shows them as blocking errors when you create the release, and policy text
moves; the code facts below do not.

## Blockers

These stop a release being accepted or, worse, accepted and then removed.

### B1. The App Bundle is built now; the upload is still manual.

`android-release.yml` runs `assembleRelease bundleRelease` on a tag and publishes both
`media-hub-<tag>-android-release.apk` and `.aab` to the GitHub release, and
`quality.yml` runs `bundleRelease` on every push as a build check (unsigned there, since
that job has no keystore). Verified locally: `./gradlew bundleRelease` produces a 2.2 MB
`app-release.aab`. What is left is the Play Console upload itself, and the first upload
needs the 1.0.0 version decision from B7.

### B2. The app updates itself outside Play. **Decided: risk accepted.**

`src/lib/utils/androidUpdate.ts:60` fetches `releases/android/latest.json`, downloads
`latest.apk` (`:91-93`) and launches the installer, and `AndroidManifest.xml:88` declares
`REQUEST_INSTALL_PACKAGES`.

The owner accepted the review risk on 2026-12-03 rather than delete the updater or split
the build into `play` and `direct` flavors. That means the Play submission carries a
sensitive permission and a code path whose only purpose is updating the app outside Play,
which the Device and Network Abuse policy addresses. If the app is rejected or removed,
the two fixes are still: delete the updater, or split it behind a flavor that drops the
permission. A flavor split renames every assemble task (`assembleRelease` becomes
`assembleDirectRelease`) in `netlify-deploy.yml`, `android-release.yml`, `android-build.yml`
and `quality.yml`, so it is a pipeline change, not a code change.

### B3. The Drive scope is the restricted one. **Decided: narrow it.**

`src/lib/google-drive.ts:18` requests `https://www.googleapis.com/auth/drive`, and the
comment above it calls it a restricted scope. Google treats `drive` as restricted
(verification plus a CASA security assessment), `drive.readonly` as sensitive
(verification), and `drive.file` as the narrow one.

The owner chose the narrow path on 2026-12-03: `drive.file` and `drive.readonly` only,
no assessment. The work that follows from it:

- `GOOGLE_DRIVE_AUTH_SCOPE` (`google-drive.ts:19`) drops to the
  `drive.readonly` + `drive.file` pair, and `GOOGLE_DRIVE_DELETE_SCOPE` goes away.
- `googleDriveSession.svelte.ts:78` gates a delete capability on that scope; it becomes
  the `drive.file` capability (delete works for files this app created or opened, not for
  arbitrary files in the user's Drive).
- The native flow passes the same scope list to Play Services
  (`google-drive-native.ts:5`), so the Android OAuth client's scopes and the consent screen
  in Google Cloud must be narrowed to match, or consent fails at runtime.
- Anything that offers "delete any Drive file" in the UI needs reviewing so it reflects the
  narrower promise rather than failing with a 403 after consent.

**Confirm at upload.**

### B4. Cleartext traffic is deliberate. Do not remove it without a proxy.

`AndroidManifest.xml:12` sets `usesCleartextTraffic="true"`. I first read that as
leftover and was wrong: `capacitor.config.ts` sets `android.allowMixedContent` for "podcasts
with HTTP stream URLs", and podcast feeds plus the radio directory can hand back `http`
media. Radio search happens to filter to `https` (`RadioView.svelte:237`); podcasts do not.
Blocking cleartext would break podcast playback on Android 9+. The manifest now carries a
comment saying so, because this is exactly the flag a future cleanup pass deletes.

The residual risk is a pre-launch scanner note, not a rejection. Removing it properly means
proxying those streams over https, which is a feature, not a cleanup.

### B5. Identity, privacy and the data safety form. **Drafted.**

`docs/play-store-submission.md` holds the privacy policy text, the Data safety answer table,
the foreground-service declaration, the reviewer access instructions and the content-rating
answers, each derived from what the code actually sends and to whom. What is left is
publishing the policy at a URL and entering the answers in the console.

The Drive connection also reads the user's display name, email and photo
(`google-drive.ts:281`, shown at `LoginView.svelte:40-41`), so Personal info is declared, not
just Files and docs. The Google API Services User Data Policy additionally requires the
Limited Use paragraph, which the policy draft includes.

### B6. Foreground service declaration.

The media notification uses `FOREGROUND_SERVICE_MEDIA_PLAYBACK`
(`AndroidManifest.xml:77`). Play asks for a declaration and a short demo video for
foreground service types. **Confirm at upload.**

### B7. Version and signing. **Version done; signing steps to follow.**

`package.json` is now `1.0.0`, which drives `VERSION_NAME` in CI (`netlify-deploy.yml:61`)
and the version the in-app updater compares, and the stale `0.0.4` fallback in
`build.gradle:40` matches it. `versionCode` stays the CI run number
(`ANDROID_VERSION_CODE: ${{ github.run_number }}`), so it increases on every published
build and never repeats, which is what Play requires.

Before the first upload:

1. Enrol in **Play App Signing**. Play generates the app signing key; the keystore in the
   repository secrets becomes the *upload* key only.
2. Back up the upload keystore and both passwords somewhere outside GitHub Actions, and
   record the SHA-1 and SHA-256 the `android:doctor` script prints. With Play App Signing
   a lost upload key can be reset; without it, the package name is lost.
3. Add the Play-generated signing certificate SHA-1 to the Google Cloud Android OAuth
   client, or Drive sign-in fails for every Play install. The build already checks the
   local keystore fingerprint against the OAuth entry, and that check must learn the Play
   certificate too.
4. Tag a release (`android-release.yml`) and upload
   `media-hub-<tag>-android-release.aab` to an internal testing track first.

### B8. 16 KB page sizes.

Required for apps targeting Android 15 and later, and this app targets 36
(`android/variables.gradle:4`). No `.so` ships today because every plugin is Java, so it
is probably already fine, but add a check to the bundle job so a future native dependency
cannot break it silently.

## Fixed today

- A media notification appeared on every cold start, before anything had played, because
  the playback service started from the restored track's metadata. It now starts on the
  first play (`055e1b3`).
- Release builds carried the `DEBUG-dim` trace on every touch and four background-resume
  console lines; both are out of release now, and the console trace stays available in dev
  (`9ab9710`).
- The splash screen. The launch theme inherited `Theme.SplashScreen` but only set
  `android:background` to a bitmap, with no `windowSplashScreenBackground`, no icon and no
  `postSplashScreenTheme`, so the activity kept the launch theme for the whole session and
  the splash bitmap stayed behind the UI. It now has the icon on the app's own navy, the
  handoff, and `installSplashScreen()` in `MainActivity` (`035c218`).
- `values/colors.xml` defines `colorPrimary`, `colorPrimaryDark` and `colorAccent`, which
  `styles.xml` had referenced all along while they existed nowhere in `res/`.
- The start-up toast about a stored error appeared on every launch, because its gate lived
  in `sessionStorage`, which every process start wipes. It is now keyed to the error's own
  `recordedAt` in `localStorage`, so it appears once per error (`a47dc1f`).

## Polish, in order of how much a user notices

1. **A media notification on every cold start.** Logcat from a fresh start shows
   `startPlaybackService: isPlaying=false title="Nachgefragt: ..."` on a restored last
   episode, so a media notification exists before the user has played anything. A media
   app should show a notification only while something is playing or paused with a track.
2. **`DEBUG-dim` logging in release builds.** `ScreenDimPlugin.java` logs on every touch
   down, enable, disable and dim. That instrumentation did its job; strip it.
3. **`console.log` in release.** `mediaEngine.svelte.ts` logs on watchdog resume and other
   transitions. Either gate them behind a dev flag or drop them at build time.
4. **Crash visibility.** The lock crash took an afternoon and a tethered phone to find.
   Once the app is on Play, the console reports crashes and ANRs for Play installations
   automatically, so enable Play vitals from day one; a Crashlytics-class SDK additionally
   covers the direct-APK channel.
5. **Notifications and strings.** `strings.xml` holds only the app name and activity title.
   The Java notification strings ("Media Hub", "Ready", "Pause", "Play", "Next") are
   hardcoded, so nothing can be translated later without moving them into resources.
6. **First run.** With no library and no Drive connection the browse view is empty. One
   welcome screen with the two paths (pick a folder, connect Drive) is worth more than any
   other polish here.
7. **Accessibility pass with TalkBack.** The code has `aria-label`s in the right places,
   but nothing has been run against a screen reader: the tab bar, the browse rows with
   their behind-content buttons, the player transport and the dim overlay are the four
   places to start. Check contrast of the cyan-on-navy palette and the 48dp minimum for the
   row action buttons.
8. **Landscape and long lists.** No orientation is locked, and the layout is mobile-first.
   Check a rotation mid-playback and a 2,000-file folder, which is now fully browseable.
9. **`largeHeap="true"`** (`AndroidManifest.xml:9`) raises the allocation ceiling instead of
   keeping memory honest. Measure once without it before release; the performance document
   has the numbers and the probe.

## Store listing and console work

- Play icon 512x512 (the repo has mipmaps, not the store asset), feature graphic 1024x500,
  at least two phone screenshots, short description (80 characters) and full description.
- Screenshot the four screens that sell it: browse with a big library, the player with the
  MiniPlayer, Pairs, and the radio history.
- Content rating questionnaire (IARC), Ads declaration (none), category (Music and audio),
  target audience (not children).
- Internal testing track first, then a staged rollout. The pre-launch report runs the app on
  real devices and would have caught the lock crash class on its own.

## Operational

- The `validate` CI job was red from 2026-12-01 because the runner images moved to Ubuntu
  26.04 and Playwright 1.58.2 cannot install chromium there. `quality.yml` now pins
  `ubuntu-24.04` with a comment saying to bump it together with Playwright.
- The bundle job now also runs `lintVitalRelease` and asserts 16 KB page alignment in the
  release APK, so lint, shrinker, resource and page-size regressions stop at merge time
  rather than at upload.
