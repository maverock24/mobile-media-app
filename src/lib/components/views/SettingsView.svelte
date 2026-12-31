<script lang="ts">
	import { env } from '$env/dynamic/public';
	import { Capacitor, CapacitorHttp } from '@capacitor/core';
	import { Filesystem, Directory } from '@capacitor/filesystem';
	import { FilePicker } from '@capawesome/capacitor-file-picker';
	import { DirectoryReader } from '$lib/native/directory-reader';
	import { googleDriveSession } from '$lib/stores/googleDriveSession.svelte';
	import { listGoogleDriveFolders, type GoogleDriveFolder } from '$lib/google-drive';
	import { ScreenDim } from '$lib/native/screen-dim';
	import { onMount } from 'svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import SleepTimerSettings from '$lib/components/settings/SleepTimerSettings.svelte';
	import { appSettings, musicSettings, podcastSettings, sleepTimerSettings, weatherSettings } from '$lib/stores/settings.svelte';
	import { requestLibraryRescan } from '$lib/stores/musicView.svelte';
	import { EQ_PRESETS } from '$lib/models/music';
	import { LIST_TILE_TONE_OPTIONS } from '$lib/utils/listTileTone';
	import {
		clearStoredRuntimeError,
		formatRuntimeErrorHistoryReport,
		formatRuntimeErrorReport,
		runtimeDiagnostics,
	} from '$lib/stores/runtimeDiagnostics.svelte';
	import {
		sleepTimer,
		clearSleepTimer,
		formatSleepTimerRemaining,
	} from '$lib/stores/sleepTimer.svelte';
	import {
		Music2,
		Mic2,
		Cloud,
		Folder,
		FolderOpen,
		X,
		ChevronLeft,
		CarFront,
		Moon,
		Palette,
		RotateCcw,
		ChevronRight,
		Check,
		Globe,
		Smartphone,
		Battery,
		Download,
		RefreshCw,
		Copy,
		ExternalLink
	} from 'lucide-svelte';
	import { addToast } from '$lib/stores/toastStore.svelte';

	type AndroidReleaseInfo = {
		version: string;
		versionCode: number;
		versionName: string;
		buildType: 'debug' | 'release';
		fileName: string;
		url: string;
		sizeBytes: number;
		sha256: string;
		publishedAt: string;
		commitSha: string;
		commitUrl: string;
	};

	let expandedSection = $state<string | null>(null);
	let androidRelease = $state<AndroidReleaseInfo | null>(null);
	let isCheckingRelease = $state(false);
	let releaseError = $state('');
	let isInstalling = $state(false);
	let installError = $state('');
	let installStep = $state<'idle' | 'downloading' | 'launching'>('idle');
	const installedVersionCode = parseInt(env.PUBLIC_BUILD_VERSION_CODE ?? '0', 10);
	const hasNewerAndroidRelease = $derived(
		installedVersionCode > 0 && (androidRelease?.versionCode ?? 0) > installedVersionCode
	);
	const releaseBaseUrl = (() => {
		const configuredBaseUrl = env.PUBLIC_RELEASE_BASE_URL?.trim().replace(/\/$/, '');
		if (configuredBaseUrl) {
			return configuredBaseUrl;
		}

		if (Capacitor.isNativePlatform()) {
			return 'https://mobile-media-app-maverock24.netlify.app';
		}

		return '';
	})();

	function resolveReleaseUrl(path: string): string {
		if (/^https?:\/\//i.test(path)) {
			return path;
		}

		if (!releaseBaseUrl) {
			return path;
		}

		return `${releaseBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
	}

	function toggle(section: string) {
		expandedSection = expandedSection === section ? null : section;
	}

	const sleepTimerSummary = $derived(
		sleepTimer.isActive
			? `Stops in ${formatSleepTimerRemaining(sleepTimer.remainingMs)}`
			: `Off · last ${sleepTimerSettings.lastDurationMin}m`
	);

	// Screen dimmer (Android-only)
	const SCREEN_DIM_PRESETS = [30, 60, 120, 600] as const;
	const screenDimSummary = $derived(
		appSettings.screenDimDelay > 0
			? `Dims after ${appSettings.screenDimDelay}s`
			: 'Off'
	);
	const isNativeAndroid = Capacitor.isNativePlatform();

	// ── Default library folders ──────────────────────────────────────
	// "Change folder" for the music sources lives here (Settings), so the MP3
	// view's source buttons just restore the saved folder.
	const defaultDriveFolderLabel = $derived(
		musicSettings.driveFolderName || (musicSettings.driveFolderId ? 'Selected Drive folder' : 'All files')
	);
	const defaultLocalFolderLabel = $derived(
		musicSettings.nativeTreeUri || musicSettings.lastFolderName ? (musicSettings.lastFolderName || 'A local folder') : 'None set'
	);

	// Local folder picker (native SAF).
	let isPickingLocalFolder = $state(false);
	async function changeLocalDefaultFolder() {
		if (!Capacitor.isPluginAvailable('FilePicker')) {
			addToast({ message: 'Local folder picking is only available in the Android app.', type: 'warning' });
			return;
		}
		isPickingLocalFolder = true;
		try {
			const result = await FilePicker.pickDirectory();
			const directory = await DirectoryReader.listEntries({ treeUri: result.path });
			await DirectoryReader.rememberTreeUri({ treeUri: result.path });
			musicSettings.nativeTreeUri = result.path;
			musicSettings.lastFolderName = directory.folderName;
			addToast({ message: `Local folder set to “${directory.folderName}”.`, type: 'info' });
		} catch (error) {
			if (!(error instanceof Error && /cancel/i.test(error.message))) {
				addToast({ message: 'Unable to open that folder.', type: 'error' });
			}
		} finally {
			isPickingLocalFolder = false;
		}
	}
	function clearLocalDefaultFolder() {
		musicSettings.nativeTreeUri = '';
		musicSettings.lastFolderName = '';
		addToast({ message: 'Local folder cleared — you will be asked to pick one.', type: 'info' });
	}

	// Drive default folder picker (embedded browse).
	let driveDefaultPickerOpen = $state(false);
	let driveDefaultFolders = $state<GoogleDriveFolder[]>([]);
	let driveDefaultPath = $state<{ id: string; name: string }[]>([]);
	let driveDefaultLoading = $state(false);
	let driveDefaultError = $state('');
	async function openDriveDefaultPicker() {
		driveDefaultPath = [];
		driveDefaultFolders = [];
		driveDefaultError = '';
		if (!googleDriveSession.hasValidToken()) {
			const ok = await googleDriveSession.signIn();
			if (!ok) {
				driveDefaultError = googleDriveSession.error || 'Google sign-in was not completed.';
				driveDefaultPickerOpen = true;
				return;
			}
		}
		driveDefaultPickerOpen = true;
		await loadDriveDefaultLevel();
	}
	async function loadDriveDefaultLevel() {
		driveDefaultLoading = true;
		driveDefaultError = '';
		try {
			const token = await googleDriveSession.ensureAccessToken(false);
			if (!token) {
				driveDefaultError = 'Sign in to Google Drive first.';
				return;
			}
			const parentId = driveDefaultPath.at(-1)?.id;
			driveDefaultFolders = await listGoogleDriveFolders(token, parentId);
		} catch (error) {
			driveDefaultError = error instanceof Error ? error.message : 'Unable to load Drive folders.';
			driveDefaultFolders = [];
		} finally {
			driveDefaultLoading = false;
		}
	}
	function navigateDriveDefaultInto(folder: GoogleDriveFolder) {
		driveDefaultPath = [...driveDefaultPath, { id: folder.id, name: folder.name }];
		void loadDriveDefaultLevel();
	}
	function navigateDriveDefaultBack() {
		driveDefaultPath = driveDefaultPath.slice(0, -1);
		void loadDriveDefaultLevel();
	}
	function setDriveDefaultFolder(folder?: GoogleDriveFolder) {
		musicSettings.driveFolderId = folder?.id ?? '';
		musicSettings.driveFolderName = folder?.name ?? '';
		driveDefaultPickerOpen = false;
		addToast({ message: folder ? `Drive folder set to “${folder.name}”.` : 'Using all of Google Drive.', type: 'info' });
	}

	function applyScreenDimDelay(delaySec: number) {
		appSettings.screenDimDelay = delaySec;
		if (!isNativeAndroid) return;
		if (delaySec > 0) {
			ScreenDim.enable({ delayMs: delaySec * 1000 }).catch(() => {});
		} else {
			ScreenDim.disable().catch(() => {});
		}
	}

	// Screen-dim enable/disable is owned by +layout (single owner) so it survives
	// leaving this screen. SettingsView only updates the setting here.
	const lastRuntimeErrorReport = $derived(
		runtimeDiagnostics.lastRuntimeError
			? formatRuntimeErrorReport(runtimeDiagnostics.lastRuntimeError)
			: ''
	);
	const runtimeDiagnosticsReport = $derived(
		runtimeDiagnostics.recentRuntimeErrors.length > 0
			? formatRuntimeErrorHistoryReport(runtimeDiagnostics.recentRuntimeErrors)
			: ''
	);

	function formatRuntimeErrorTimestamp(timestamp: number): string {
		return new Date(timestamp).toLocaleString();
	}

	async function copyLastRuntimeError(): Promise<void> {
		if (!runtimeDiagnostics.lastRuntimeError) return;

		try {
			if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(runtimeDiagnosticsReport);
			} else if (typeof document !== 'undefined') {
				const textarea = document.createElement('textarea');
				textarea.value = runtimeDiagnosticsReport;
				textarea.setAttribute('readonly', 'true');
				textarea.style.position = 'fixed';
				textarea.style.opacity = '0';
				document.body.appendChild(textarea);
				textarea.select();
				const copied = document.execCommand('copy');
				document.body.removeChild(textarea);
				if (!copied) throw new Error('Copy command failed');
			} else {
				throw new Error('Clipboard unavailable');
			}

			addToast({ message: 'Crash report copied.', type: 'info', autoDismissMs: 2500 });
		} catch {
			addToast({ message: 'Could not copy the crash report.', type: 'error' });
		}
	}

	function clearLastRuntimeError(): void {
		clearStoredRuntimeError();
		addToast({ message: 'Stored crash report cleared.', type: 'info', autoDismissMs: 2500 });
	}

	async function loadAndroidRelease() {
		isCheckingRelease = true;
		releaseError = '';

		try {
			const url = resolveReleaseUrl(`/releases/android/latest.json?ts=${Date.now()}`);
			let release: AndroidReleaseInfo;

			if (Capacitor.isNativePlatform()) {
				// Use CapacitorHttp on Android — plain fetch() from capacitor://localhost
				// is unreliable for cross-origin requests in Capacitor 8's WebView.
				const resp = await CapacitorHttp.get({ url });
				if (resp.status === 404) {
					androidRelease = null;
					return;
				}
				if (resp.status !== 200) {
					throw new Error(`Unable to load release info — server returned ${resp.status}`);
				}
				release = resp.data as AndroidReleaseInfo;
			} else {
				const response = await fetch(url, { cache: 'no-store' });
				if (response.status === 404) {
					androidRelease = null;
					return;
				}
				if (!response.ok) {
					throw new Error(`Unable to load the latest Android build (${response.status})`);
				}
				release = (await response.json()) as AndroidReleaseInfo;
			}

			androidRelease = {
				...release,
				url: resolveReleaseUrl(release.url)
			};
		} catch (error) {
			androidRelease = null;
			const msg = error instanceof Error ? error.message : '';
			releaseError = /failed to fetch|failed to connect|network/i.test(msg)
				? 'Could not reach update server. Check your connection and try again.'
				: (msg || 'Unable to load the latest Android build.');
		} finally {
			isCheckingRelease = false;
		}
	}

	function formatReleaseDate(value: string) {
		const date = new Date(value);

		if (Number.isNaN(date.getTime())) {
			return value;
		}

		return new Intl.DateTimeFormat(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(date);
	}

	function formatFileSize(sizeBytes: number) {
		if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
			return 'Unknown size';
		}

		const units = ['B', 'KB', 'MB', 'GB'];
		let value = sizeBytes;
		let unitIndex = 0;

		while (value >= 1024 && unitIndex < units.length - 1) {
			value /= 1024;
			unitIndex += 1;
		}

		const digits = unitIndex === 0 ? 0 : 1;
		return `${value.toFixed(digits)} ${units[unitIndex]}`;
	}

	async function installUpdate() {
		if (!androidRelease) return;

		// Reject non-HTTPS download URLs
		try {
			const parsed = new URL(androidRelease.url);
			if (parsed.protocol !== 'https:') {
				installError = 'APK download URL must use HTTPS.';
				return;
			}
		} catch {
			installError = 'APK download URL is invalid.';
			return;
		}

		isInstalling = true;
		installError = '';
		installStep = 'downloading';
		try {
			const { path } = await Filesystem.downloadFile({
				url: androidRelease.url,
				path: 'update.apk',
				directory: Directory.Cache
			});
			if (!path) throw new Error('Download failed — no file path returned.');

			// SHA-256 integrity check — skip on Android to avoid loading the
			// entire APK (~100MB+) into WebView memory (causes OOM).
			// Android's package manager verifies the APK signature on install.
			if (androidRelease.sha256 && Capacitor.getPlatform() !== 'android') {
				const { data } = await Filesystem.readFile({ path: 'update.apk', directory: Directory.Cache });
				const binary = atob(data as string);
				const bytes = new Uint8Array(binary.length);
				for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
				const hashBuffer = await crypto.subtle.digest('SHA-256', bytes.buffer);
				const hashHex = Array.from(new Uint8Array(hashBuffer))
					.map(b => b.toString(16).padStart(2, '0')).join('');
				if (hashHex !== androidRelease.sha256.toLowerCase()) {
					await Filesystem.deleteFile({ path: 'update.apk', directory: Directory.Cache }).catch(() => {});
					throw new Error('APK integrity check failed — the file may be corrupt or tampered with.');
				}
			}

			installStep = 'launching';
			await DirectoryReader.installApk({ path });
		} catch (err) {
			installError = err instanceof Error ? err.message : 'Failed to install update.';
		} finally {
			isInstalling = false;
			installStep = 'idle';
		}
	}

	onMount(() => {
		void loadAndroidRelease();
	});

	function resetAll() {
		if (!confirm('Reset all settings to defaults?')) return;
		// app
		appSettings.theme = 'system';
		appSettings.accentColor = 'slate';
		appSettings.fontSize = 'md';
		appSettings.reducedMotion = false;
		appSettings.hapticFeedback = true;
		appSettings.driveMode = false;
		appSettings.mediaControlsPosition = 'bottom';
		appSettings.listTileTone = 'default';
		// music
		musicSettings.volume = 80;
		musicSettings.isMuted = false;
		musicSettings.isShuffle = false;
		musicSettings.isRepeat = false;
		musicSettings.librarySource = 'device';
		musicSettings.crossfadeDuration = 0;
		musicSettings.equalizerPreset = 'flat';
		musicSettings.showAlbumArt = true;
		musicSettings.autoPlay = false;
		musicSettings.rewindOnPrev = true;
		musicSettings.sortOrder = 'filename';
		// podcasts
		podcastSettings.playbackSpeed = 1.0;
		podcastSettings.skipBackSeconds = 10;
		podcastSettings.skipForwardSeconds = 30;
		podcastSettings.trimSilence = false;
		podcastSettings.boostVolume = false;
		podcastSettings.defaultTab = 'subscribed';
		podcastSettings.markPlayedThreshold = 90;
		podcastSettings.autoMarkPlayed = true;
		// sleep timer
		sleepTimerSettings.endsAt = 0;
		sleepTimerSettings.lastDurationMin = 30;
		clearSleepTimer({ silent: true });
		// screen dimmer
		applyScreenDimDelay(0);
		// weather
		weatherSettings.units = 'C';
		weatherSettings.windUnit = 'kmh';
		weatherSettings.showHourly = true;
		weatherSettings.show7Day = true;
		weatherSettings.showHumidity = true;
		weatherSettings.showWind = true;
		weatherSettings.showVisibility = true;
		weatherSettings.showFeelsLike = true;
	}
</script>

<div class="flex flex-col h-full bg-background/85 overflow-y-auto">
	<div class="flex-1 divide-y">

		<!-- ── App / Appearance ──────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('app')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-slate-400 to-slate-600 flex items-center justify-center shrink-0">
					<Palette class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Appearance</p>
					<p class="text-xs text-muted-foreground capitalize">{appSettings.theme} theme · {appSettings.fontSize} text · controls {appSettings.mediaControlsPosition} · tiles {appSettings.listTileTone}{appSettings.driveMode ? ' · drive mode on' : ''}</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'app' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'app'}
				<div class="settings-panel-body px-4 pb-4 space-y-4">
					<!-- Theme -->
					<div>
						<p class="text-sm font-medium mb-2">Theme</p>
						<div class="flex gap-2">
							{#each ['light', 'dark', 'system'] as t}
								<button
									class="flex-1 py-2 rounded-lg text-sm border transition-colors {appSettings.theme === t ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => (appSettings.theme = t as typeof appSettings.theme)}
								>
									{t.charAt(0).toUpperCase() + t.slice(1)}
								</button>
							{/each}
						</div>
					</div>
					<!-- Accent Colour -->
					<div>
						<p class="text-sm font-medium mb-2">Accent Color</p>
						<div class="flex flex-wrap gap-2">
							{#each [
								{ id: 'slate', bg: 'bg-slate-500' },
								{ id: 'blue', bg: 'bg-blue-500' },
								{ id: 'violet', bg: 'bg-violet-500' },
								{ id: 'rose', bg: 'bg-rose-500' },
								{ id: 'orange', bg: 'bg-orange-500' },
								{ id: 'green', bg: 'bg-green-500' }
							] as c}
								<button
									class="w-9 h-9 rounded-full flex items-center justify-center {c.bg} transition-transform {appSettings.accentColor === c.id ? 'scale-110 ring-2 ring-offset-2 ring-foreground' : ''}"
									onclick={() => (appSettings.accentColor = c.id as typeof appSettings.accentColor)}
								>
									{#if appSettings.accentColor === c.id}
										<Check class="w-4 h-4 text-white" />
									{/if}
								</button>
							{/each}
						</div>
					</div>
					<!-- Font Size -->
					<div>
						<p class="text-sm font-medium mb-2">Font Size</p>
						<div class="flex gap-2">
							{#each [{ id: 'sm', label: 'Small' }, { id: 'md', label: 'Medium' }, { id: 'lg', label: 'Large' }] as fs}
								<button
									class="flex-1 py-2 rounded-lg text-sm border transition-colors {appSettings.fontSize === fs.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => (appSettings.fontSize = fs.id as typeof appSettings.fontSize)}
								>
									{fs.label}
								</button>
							{/each}
						</div>
					</div>
					<!-- Toggles -->
					<div class="space-y-3">
						<label class="flex items-center justify-between">
							<span class="text-sm">Reduced Motion</span>
							<button
								role="switch"
								aria-label="Reduced Motion"
								aria-checked={appSettings.reducedMotion}
								onclick={() => (appSettings.reducedMotion = !appSettings.reducedMotion)}
								class="w-10 h-6 rounded-full transition-colors {appSettings.reducedMotion ? 'bg-primary' : 'bg-secondary'} relative"
							>
								<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {appSettings.reducedMotion ? 'left-4' : 'left-0.5'}"></span>
							</button>
						</label>
						<label class="flex items-center justify-between">
							<span class="text-sm">Haptic Feedback</span>
							<button
								role="switch"
								aria-label="Haptic Feedback"
								aria-checked={appSettings.hapticFeedback}
								onclick={() => (appSettings.hapticFeedback = !appSettings.hapticFeedback)}
								class="w-10 h-6 rounded-full transition-colors {appSettings.hapticFeedback ? 'bg-primary' : 'bg-secondary'} relative"
							>
								<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {appSettings.hapticFeedback ? 'left-4' : 'left-0.5'}"></span>
							</button>
						</label>
						<div class="settings-control-card rounded-xl border px-3 py-3">
							<p class="text-sm font-medium mb-1">Media Controls Position</p>
							<p class="text-xs text-muted-foreground mb-3">Show the current media controls above the list or keep them below it.</p>
							<div class="flex gap-2">
								{#each [
									{ id: 'top', label: 'Top' },
									{ id: 'bottom', label: 'Bottom' }
								] as option}
									<button
										class="flex-1 py-2 rounded-lg text-sm border transition-colors {appSettings.mediaControlsPosition === option.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
										onclick={() => (appSettings.mediaControlsPosition = option.id as typeof appSettings.mediaControlsPosition)}
									>
										{option.label}
									</button>
								{/each}
							</div>
						</div>
						<div class="settings-control-card rounded-xl border px-3 py-3">
							<p class="text-sm font-medium mb-1">List Tile Color</p>
							<p class="text-xs text-muted-foreground mb-3">Tint music, podcast, and radio list rows with a stronger color that stays visible in Drive mode too.</p>
							<div class="flex gap-2">
								{#each LIST_TILE_TONE_OPTIONS as option}
									<button
										class="flex-1 py-2 rounded-lg text-sm border transition-colors {appSettings.listTileTone === option.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
										onclick={() => (appSettings.listTileTone = option.id as typeof appSettings.listTileTone)}
									>
										{option.label}
									</button>
								{/each}
							</div>
						</div>
						<label class="settings-control-card flex items-center justify-between gap-3 rounded-xl border px-3 py-3">
							<div class="min-w-0">
								<div class="flex items-center gap-2">
									<CarFront class="w-4 h-4 text-primary shrink-0" />
									<span class="text-sm font-medium">Drive Mode</span>
								</div>
								<p class="text-xs text-muted-foreground mt-1">Essential tabs only, larger text, higher contrast, and bigger media controls.</p>
							</div>
							<button
								role="switch"
								aria-label="Drive Mode"
								aria-checked={appSettings.driveMode}
								onclick={() => (appSettings.driveMode = !appSettings.driveMode)}
								class="w-10 h-6 rounded-full transition-colors {appSettings.driveMode ? 'bg-primary' : 'bg-secondary'} relative shrink-0"
							>
								<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {appSettings.driveMode ? 'left-4' : 'left-0.5'}"></span>
							</button>
						</label>
					</div>
				</div>
			{/if}
		</div>

		<!-- ── Sleep Timer ───────────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('sleep-timer')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-slate-700 flex items-center justify-center shrink-0">
					<Moon class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Sleep Timer</p>
					<p class="text-xs text-muted-foreground">{sleepTimerSummary}</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'sleep-timer' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'sleep-timer'}
			<SleepTimerSettings />
		{/if}
		</div>

		<!-- ── Screen Dimmer ────────────────────────────────── -->
		{#if isNativeAndroid}
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('screen-dim')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center shrink-0">
					<Battery class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Screen Dimmer</p>
					<p class="text-xs text-muted-foreground">{screenDimSummary}</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'screen-dim' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'screen-dim'}
				<div class="settings-panel-body px-4 pb-4 space-y-4">
					<p class="text-xs text-muted-foreground leading-relaxed">
						Dim the screen after a period of inactivity to save battery. Touch the screen at any time to restore full brightness.
					</p>
					<div>
						<p class="text-sm font-medium mb-2">Dim after</p>
						<div class="flex flex-wrap gap-2">
							<button
								class="px-3 py-1.5 rounded-lg text-xs border transition-colors {appSettings.screenDimDelay === 0 ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
								onclick={() => applyScreenDimDelay(0)}
							>
								Off
							</button>
							{#each SCREEN_DIM_PRESETS as seconds}
								<button
									class="px-3 py-1.5 rounded-lg text-xs border transition-colors {appSettings.screenDimDelay === seconds ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => applyScreenDimDelay(seconds)}
								>
									{seconds >= 60 ? `${seconds / 60} min` : `${seconds}s`}
								</button>
							{/each}
						</div>
					</div>
				</div>
			{/if}
		</div>
		{/if}

		<!-- ── Music ─────────────────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('music')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-purple-500 to-indigo-600 flex items-center justify-center shrink-0">
					<Music2 class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Music Player</p>
					<p class="text-xs text-muted-foreground">Vol {musicSettings.volume}% · {musicSettings.sortOrder} sort · {musicSettings.equalizerPreset} EQ</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'music' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'music'}
				<div class="settings-panel-body px-4 pb-4 space-y-4">
					<!-- Volume -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<p class="text-sm font-medium">Default Volume</p>
							<span class="text-sm text-muted-foreground">{musicSettings.volume}%</span>
						</div>
						<input
							type="range" min="0" max="100"
							value={musicSettings.volume}
							oninput={(e) => (musicSettings.volume = +(e.target as HTMLInputElement).value)}
							class="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-secondary accent-primary"
						/>
					</div>
					<!-- Sort Order -->
					<div>
						<p class="text-sm font-medium mb-2">Sort Order</p>
						<div class="flex gap-2">
							{#each [{ id: 'filename', label: 'File Name' }, { id: 'title', label: 'Title' }, { id: 'artist', label: 'Artist' }] as s}
								<button
									class="flex-1 py-2 rounded-lg text-xs border transition-colors {musicSettings.sortOrder === s.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => (musicSettings.sortOrder = s.id as typeof musicSettings.sortOrder)}
								>
									{s.label}
								</button>
							{/each}
						</div>
					</div>
					<!-- Equalizer -->
					<div>
						<p class="text-sm font-medium mb-2">Equalizer Preset</p>
						<div class="flex flex-wrap gap-2">
							{#each ['flat', 'bass', 'treble', 'vocal', 'classical'] as preset}
								<button
									class="px-3 py-1.5 rounded-lg text-xs border capitalize transition-colors {musicSettings.equalizerPreset === preset ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => {
									const gains = EQ_PRESETS[preset];
									if (gains) {
										musicSettings.eqBands = [...gains];
										musicSettings.equalizerPreset = preset as typeof musicSettings.equalizerPreset;
									}
								}}
								>
									{preset}
								</button>
							{/each}
						</div>
					</div>
					<!-- Crossfade -->
					<div>
						<div class="flex items-center justify-between mb-1">
							<p class="text-sm font-medium">Crossfade</p>
							<span class="text-sm text-muted-foreground">{musicSettings.crossfadeDuration === 0 ? 'Off' : `${musicSettings.crossfadeDuration}s`}</span>
						</div>
						<input
							type="range" min="0" max="10" step="1"
							value={musicSettings.crossfadeDuration}
							oninput={(e) => (musicSettings.crossfadeDuration = +(e.target as HTMLInputElement).value)}
							class="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-secondary accent-primary"
						/>
					</div>
					<!-- Toggles -->
					<div class="space-y-3">
						{#each [
							{ key: 'autoPlay', label: 'Auto-Play on folder open' },
							{ key: 'rewindOnPrev', label: 'Rewind on Prev (if >3s)' },
							{ key: 'showAlbumArt', label: 'Show album art area' }
						] as item}
							<label class="flex items-center justify-between">
								<span class="text-sm">{item.label}</span>
								<button
									role="switch"
									aria-label={item.label}
									aria-checked={(musicSettings as Record<string, unknown>)[item.key] as boolean}
									onclick={() => {
										(musicSettings as Record<string, unknown>)[item.key] = !(musicSettings as Record<string, unknown>)[item.key];
									}}
									class="w-10 h-6 rounded-full transition-colors {(musicSettings as Record<string, unknown>)[item.key] ? 'bg-primary' : 'bg-secondary'} relative"
								>
									<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {(musicSettings as Record<string, unknown>)[item.key] ? 'left-4' : 'left-0.5'}"></span>
								</button>
							</label>
						{/each}
					</div>
					<div class="pt-1 space-y-2">
						<button
							class="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border border-border text-sm font-medium transition-colors hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
							onclick={() => requestLibraryRescan()}
							disabled={musicSettings.librarySource !== 'drive' && !musicSettings.nativeTreeUri && !musicSettings.lastFolderName}
						>
							<RefreshCw class="w-4 h-4" />
							Rescan Current Library Index
						</button>
						<p class="text-xs text-muted-foreground">Refresh the saved music index after adding or removing files from a folder.</p>
					</div>

					<!-- Default library folders ("change folder" lives here; the MP3 view's
					     source buttons restore these instead of re-prompting) -->
					<div class="space-y-3 border-t pt-4">
						<div>
							<p class="text-sm font-medium">Default Folders</p>
							<p class="text-xs text-muted-foreground mt-0.5">The Local and Cloud buttons in the MP3 view open these folders directly. Change them here.</p>
						</div>

						<div class="rounded-xl border p-3 space-y-2">
							<div class="flex items-center justify-between gap-2">
								<span class="flex items-center gap-2 text-sm font-medium"><FolderOpen class="w-4 h-4 text-primary" /> Local device folder</span>
							</div>
							<p class="text-xs text-muted-foreground break-words">{defaultLocalFolderLabel}</p>
							<div class="flex gap-2">
								<button
									class="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-border transition-colors hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
									onclick={() => void changeLocalDefaultFolder()}
									disabled={isPickingLocalFolder}
								>
									{#if isPickingLocalFolder}
										<RefreshCw class="w-4 h-4 animate-spin" />
										Picking…
									{:else}
										<FolderOpen class="w-4 h-4" />
										Change…
									{/if}
								</button>
								{#if musicSettings.nativeTreeUri || musicSettings.lastFolderName}
									<button
										class="px-3 py-2 rounded-lg text-sm border border-border transition-colors hover:bg-accent disabled:opacity-50"
										onclick={clearLocalDefaultFolder}
										disabled={isPickingLocalFolder}
										aria-label="Clear local folder"
									>
										<X class="w-4 h-4" />
									</button>
								{/if}
							</div>
							{#if !Capacitor.isPluginAvailable('FilePicker')}
								<p class="text-xs text-muted-foreground">Folder picking is only available in the Android app.</p>
							{/if}
						</div>

						<div class="rounded-xl border p-3 space-y-2">
							<span class="flex items-center gap-2 text-sm font-medium"><Cloud class="w-4 h-4 text-primary" /> Google Drive folder</span>
							<p class="text-xs text-muted-foreground break-words">{defaultDriveFolderLabel}</p>
							<div class="flex gap-2">
								<button
									class="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-border transition-colors hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
									onclick={() => void openDriveDefaultPicker()}
									disabled={!googleDriveSession.configured}
								>
									<Cloud class="w-4 h-4" />
									Change…
								</button>
								{#if musicSettings.driveFolderId || musicSettings.driveFolderName}
									<button
										class="px-3 py-2 rounded-lg text-sm border border-border transition-colors hover:bg-accent"
										onclick={() => setDriveDefaultFolder(undefined)}
										aria-label="Use all of Google Drive"
										title="Use all of Google Drive"
									>
										<Globe class="w-4 h-4" />
									</button>
								{/if}
							</div>
							{#if !googleDriveSession.configured}
								<p class="text-xs text-muted-foreground">Google Drive is not configured (PUBLIC_GOOGLE_CLIENT_ID).</p>
							{/if}
							<label class="flex items-center justify-between gap-3 pt-1">
								<div class="min-w-0">
									<span class="text-sm font-medium">Use browser for Google sign-in</span>
									<p class="text-xs text-muted-foreground mt-0.5">Android: sign in through the system browser instead of Google Play Services.</p>
								</div>
								<button
									role="switch"
									aria-label="Use browser for Google sign-in"
									aria-checked={appSettings.googleDriveBrowserAuth}
									onclick={() => (appSettings.googleDriveBrowserAuth = !appSettings.googleDriveBrowserAuth)}
									class="w-10 h-6 rounded-full transition-colors {appSettings.googleDriveBrowserAuth ? 'bg-primary' : 'bg-secondary'} relative shrink-0"
								>
									<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {appSettings.googleDriveBrowserAuth ? 'left-4' : 'left-0.5'}"></span>
								</button>
							</label>
						</div>
					</div>
				</div>
			{/if}
		</div>

		<!-- ── Podcasts ───────────────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('podcasts')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-rose-500 to-pink-600 flex items-center justify-center shrink-0">
					<Mic2 class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Podcasts</p>
					<p class="text-xs text-muted-foreground">{podcastSettings.playbackSpeed}× speed · skip {podcastSettings.skipForwardSeconds}s forward</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'podcasts' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'podcasts'}
				<div class="settings-panel-body px-4 pb-4 space-y-4">
					<!-- Playback Speed -->
					<div>
						<p class="text-sm font-medium mb-2">Playback Speed</p>
						<div class="flex flex-wrap gap-2">
							{#each [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as speed}
								<button
									class="px-3 py-1.5 rounded-lg text-xs border transition-colors {podcastSettings.playbackSpeed === speed ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => (podcastSettings.playbackSpeed = speed)}
								>
									{speed}×
								</button>
							{/each}
						</div>
					</div>
					<!-- Skip Seconds -->
					<div class="grid grid-cols-2 gap-4">
						<div>
							<div class="flex justify-between mb-1">
								<p class="text-xs font-medium">Skip Back</p>
								<span class="text-xs text-muted-foreground">{podcastSettings.skipBackSeconds}s</span>
							</div>
							<input
								type="range" min="5" max="60" step="5"
								value={podcastSettings.skipBackSeconds}
								oninput={(e) => (podcastSettings.skipBackSeconds = +(e.target as HTMLInputElement).value)}
								class="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-secondary accent-primary"
							/>
						</div>
						<div>
							<div class="flex justify-between mb-1">
								<p class="text-xs font-medium">Skip Forward</p>
								<span class="text-xs text-muted-foreground">{podcastSettings.skipForwardSeconds}s</span>
							</div>
							<input
								type="range" min="5" max="90" step="5"
								value={podcastSettings.skipForwardSeconds}
								oninput={(e) => (podcastSettings.skipForwardSeconds = +(e.target as HTMLInputElement).value)}
								class="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-secondary accent-primary"
							/>
						</div>
					</div>
					<!-- Mark Played Threshold -->
					<div>
						<div class="flex justify-between mb-1">
							<p class="text-sm font-medium">Mark-Played Threshold</p>
							<span class="text-sm text-muted-foreground">{podcastSettings.markPlayedThreshold}%</span>
						</div>
						<input
							type="range" min="50" max="100" step="5"
							value={podcastSettings.markPlayedThreshold}
							oninput={(e) => (podcastSettings.markPlayedThreshold = +(e.target as HTMLInputElement).value)}
							class="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-secondary accent-primary"
						/>
					</div>
					<!-- Toggles -->
					<div class="space-y-3">
						{#each [
							{ key: 'trimSilence', label: 'Trim silence' },
							{ key: 'boostVolume', label: 'Volume boost' },
							{ key: 'autoMarkPlayed', label: 'Auto-mark as played' }
						] as item}
							<label class="flex items-center justify-between">
								<span class="text-sm">{item.label}</span>
								<button
									role="switch"
									aria-label={item.label}
									aria-checked={(podcastSettings as Record<string, unknown>)[item.key] as boolean}
									onclick={() => {
										(podcastSettings as Record<string, unknown>)[item.key] = !(podcastSettings as Record<string, unknown>)[item.key];
									}}
									class="w-10 h-6 rounded-full transition-colors {(podcastSettings as Record<string, unknown>)[item.key] ? 'bg-primary' : 'bg-secondary'} relative"
								>
									<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {(podcastSettings as Record<string, unknown>)[item.key] ? 'left-4' : 'left-0.5'}"></span>
								</button>
							</label>
						{/each}
					</div>
				</div>
			{/if}
		</div>

		<!-- ── Weather ───────────────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('weather')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-400 to-blue-500 flex items-center justify-center shrink-0">
					<Cloud class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Weather</p>
					<p class="text-xs text-muted-foreground">°{weatherSettings.units} · {weatherSettings.windUnit} · {weatherSettings.savedCities.length} cities</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'weather' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'weather'}
				<div class="settings-panel-body px-4 pb-4 space-y-4">
					<!-- Temperature Unit -->
					<div>
						<p class="text-sm font-medium mb-2">Temperature Unit</p>
						<div class="flex gap-2">
							{#each [{ id: 'C', label: '°C Celsius' }, { id: 'F', label: '°F Fahrenheit' }] as u}
								<button
									class="flex-1 py-2 rounded-lg text-sm border transition-colors {weatherSettings.units === u.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => (weatherSettings.units = u.id as 'C' | 'F')}
								>
									{u.label}
								</button>
							{/each}
						</div>
					</div>
					<!-- Wind Unit -->
					<div>
						<p class="text-sm font-medium mb-2">Wind Speed Unit</p>
						<div class="flex gap-2">
							{#each [{ id: 'kmh', label: 'km/h' }, { id: 'mph', label: 'mph' }, { id: 'ms', label: 'm/s' }] as w}
								<button
									class="flex-1 py-2 rounded-lg text-sm border transition-colors {weatherSettings.windUnit === w.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-accent'}"
									onclick={() => (weatherSettings.windUnit = w.id as typeof weatherSettings.windUnit)}
								>
									{w.label}
								</button>
							{/each}
						</div>
					</div>
					<!-- Visible Cards -->
					<div class="space-y-3">
						<p class="text-sm font-medium">Visible Data Cards</p>
						{#each [
							{ key: 'showHourly', label: 'Hourly forecast' },
							{ key: 'show7Day', label: '7-day forecast' },
							{ key: 'showHumidity', label: 'Humidity' },
							{ key: 'showWind', label: 'Wind speed' },
							{ key: 'showVisibility', label: 'Visibility' },
							{ key: 'showFeelsLike', label: 'Feels like' }
						] as item}
							<label class="flex items-center justify-between">
								<span class="text-sm">{item.label}</span>
								<button
									role="switch"
									aria-label={item.label}
									aria-checked={(weatherSettings as Record<string, unknown>)[item.key] as boolean}
									onclick={() => {
										(weatherSettings as Record<string, unknown>)[item.key] = !(weatherSettings as Record<string, unknown>)[item.key];
									}}
									class="w-10 h-6 rounded-full transition-colors {(weatherSettings as Record<string, unknown>)[item.key] ? 'bg-primary' : 'bg-secondary'} relative"
								>
									<span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all {(weatherSettings as Record<string, unknown>)[item.key] ? 'left-4' : 'left-0.5'}"></span>
								</button>
							</label>
						{/each}
					</div>
				</div>
			{/if}
		</div>

		<!-- ── App Updates ───────────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('updates')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-400 to-orange-600 flex items-center justify-center shrink-0">
					<Smartphone class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">App Updates</p>
					<p class="text-xs text-muted-foreground">
						{#if androidRelease && installedVersionCode > 0}
							{#if androidRelease.versionCode > installedVersionCode}
								Update available · {androidRelease.versionName}
							{:else}
								Up to date · {androidRelease.versionName}
							{/if}
						{:else if androidRelease}
							{androidRelease.versionName} · {androidRelease.buildType} APK
						{:else if isCheckingRelease}
							Checking latest Android build
						{:else}
							Install the latest Android APK from this site
						{/if}
					</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'updates' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'updates'}
				<div class="settings-panel-body px-4 pb-4 space-y-3">
					<p class="text-xs text-muted-foreground leading-relaxed">
						Each production Netlify deploy can publish the newest Android APK here. Open this page on an Android device, download the APK, and confirm the install prompt.
					</p>

					{#if isCheckingRelease}
						<div class="settings-control-card rounded-xl border px-3 py-3 text-sm text-muted-foreground">
							Checking the latest Android build...
						</div>
					{:else if releaseError}
						<div class="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive">
							{releaseError}
						</div>
					{:else if androidRelease}
						<div class="settings-control-card rounded-xl border p-4 space-y-3">
							<div class="flex items-start justify-between gap-3">
								<div>
									<p class="font-medium leading-tight">Android build {androidRelease.versionName}</p>
									<p class="text-xs text-muted-foreground mt-1">Published {formatReleaseDate(androidRelease.publishedAt)}</p>
								</div>
								<div class="flex flex-col items-end gap-1">
									<span class="rounded-full bg-primary/10 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-primary">
										{androidRelease.buildType}
									</span>
									{#if installedVersionCode > 0}
										{#if hasNewerAndroidRelease}
											<span class="rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
												Update available
											</span>
										{:else}
											<span class="rounded-full bg-green-500/15 px-2.5 py-1 text-[11px] font-medium text-green-600 dark:text-green-400">
												Up to date
											</span>
										{/if}
									{/if}
								</div>
							</div>

							<div class="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
								<div>
									<p class="uppercase tracking-wide text-[10px]">Size</p>
									<p class="mt-1 text-foreground">{formatFileSize(androidRelease.sizeBytes)}</p>
								</div>
								<div>
									<p class="uppercase tracking-wide text-[10px]">Latest Build</p>
									<p class="mt-1 text-foreground">
										#{androidRelease.versionCode}
										{#if installedVersionCode > 0}
											<span class="text-muted-foreground"> · installed #{installedVersionCode}</span>
										{/if}
									</p>
								</div>
							</div>

							<div class="flex flex-col gap-2">
								{#if hasNewerAndroidRelease}
									{#if Capacitor.isNativePlatform()}
										<button
											class="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60 disabled:pointer-events-none"
											onclick={() => void installUpdate()}
											disabled={isInstalling}
										>
											{#if installStep === 'downloading'}
												<RefreshCw class="w-4 h-4 animate-spin" />
												Downloading…
											{:else if installStep === 'launching'}
												<RefreshCw class="w-4 h-4 animate-spin" />
												Launching installer…
											{:else}
												<Download class="w-4 h-4" />
												Install Update
											{/if}
										</button>
										{#if installError}
											<p class="text-xs text-destructive">{installError}</p>
										{/if}
									{:else}
										<a
											href={androidRelease.url}
											class="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
											download={androidRelease.fileName}
										>
											<Download class="w-4 h-4" />
											Download Latest Android APK
										</a>
									{/if}
								{/if}
								<a
									href={androidRelease.commitUrl}
									target="_blank"
									rel="noreferrer"
									class="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-input bg-background px-4 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
								>
									<ExternalLink class="w-4 h-4" />
									View Source Commit
								</a>
							</div>

							<p class="text-[11px] text-muted-foreground break-all">
								SHA-256 {androidRelease.sha256}
							</p>
						</div>
					{:else}
						<div class="settings-control-card rounded-xl border px-3 py-3 text-sm text-muted-foreground">
							No Android package has been published to this deployment yet.
						</div>
					{/if}

					<button
						class="inline-flex items-center gap-2 text-sm font-medium text-primary disabled:opacity-50"
						onclick={() => void loadAndroidRelease()}
						disabled={isCheckingRelease}
					>
						<RefreshCw class="w-4 h-4 {isCheckingRelease ? 'animate-spin' : ''}" />
						{isCheckingRelease ? 'Checking…' : 'Refresh build info'}
					</button>
				</div>
			{/if}
		</div>

		<!-- ── Data ──────────────────────────────────────────── -->
		<div>
			<button class="tap-feedback settings-section-trigger w-full flex items-center gap-3 px-4 py-4 text-left transition-colors" onclick={() => toggle('data')}>
				<div class="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shrink-0">
					<Globe class="w-5 h-5 text-white" />
				</div>
				<div class="flex-1 min-w-0">
					<p class="font-semibold text-[0.95rem] leading-tight">Data &amp; Storage</p>
					<p class="text-xs text-muted-foreground">Settings stored in browser localStorage</p>
				</div>
				<ChevronRight class="w-4 h-4 text-muted-foreground transition-transform {expandedSection === 'data' ? 'rotate-90' : ''}" />
			</button>
			{#if expandedSection === 'data'}
				<div class="settings-panel-body px-4 pb-4 space-y-3">
					<p class="text-xs text-muted-foreground leading-relaxed">
						All settings are automatically saved to your browser's localStorage and restored on next visit. No data is sent to any server.
					</p>
					<div class="settings-control-card rounded-xl border px-3 py-3 space-y-3">
						<div class="flex items-start justify-between gap-3">
							<div class="min-w-0">
								<p class="text-sm font-medium">Runtime diagnostics</p>
								{#if runtimeDiagnostics.lastRuntimeError}
									<p class="text-xs text-muted-foreground mt-1">
										{formatRuntimeErrorTimestamp(runtimeDiagnostics.lastRuntimeError.recordedAt)}
										· {runtimeDiagnostics.lastRuntimeError.source}
										{#if runtimeDiagnostics.lastRuntimeError.activeTab}
											· {runtimeDiagnostics.lastRuntimeError.activeTab}
										{/if}
										· {runtimeDiagnostics.recentRuntimeErrors.length} entr{runtimeDiagnostics.recentRuntimeErrors.length === 1 ? 'y' : 'ies'}
									</p>
								{:else}
									<p class="text-xs text-muted-foreground mt-1">No stored runtime diagnostics.</p>
								{/if}
							</div>
							{#if runtimeDiagnostics.lastRuntimeError}
								<div class="flex items-center gap-2 shrink-0">
									<Button variant="outline" class="h-8 px-3 text-xs gap-1.5" onclick={copyLastRuntimeError}>
										<Copy class="w-3.5 h-3.5" />
										Copy report
									</Button>
									<Button variant="ghost" class="h-8 px-3 text-xs" onclick={clearLastRuntimeError}>
										Clear
									</Button>
								</div>
							{/if}
						</div>

						{#if runtimeDiagnostics.lastRuntimeError}
							<div class="rounded-lg border border-border/60 bg-background/85 px-3 py-2 max-h-44 overflow-y-auto">
								<pre class="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">{runtimeDiagnosticsReport}</pre>
							</div>
							<p class="text-[11px] text-muted-foreground leading-relaxed">
								Captures the most recent JavaScript runtime errors, unhandled promise rejections, and console.error messages so you can copy more app context after reopening. Native Android process crashes still need device logs.
							</p>
						{/if}
					</div>
					<Button
						variant="outline"
						class="w-full gap-2 text-destructive border-destructive/40 hover:bg-destructive/10"
						onclick={resetAll}
					>
						<RotateCcw class="w-4 h-4" />
						Reset All Settings to Defaults
					</Button>
				</div>
			{/if}
		</div>

	</div>

</div>

{#if driveDefaultPickerOpen}
<div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
	<button class="absolute inset-0 bg-black/60 backdrop-blur-sm" onclick={() => (driveDefaultPickerOpen = false)} aria-label="Close"></button>
	<div class="relative z-10 w-full max-w-md bg-card rounded-t-2xl sm:rounded-2xl shadow-2xl border border-border flex flex-col max-h-[80dvh]">
		<div class="px-4 pt-4 pb-3 border-b shrink-0 flex items-center gap-2">
			{#if driveDefaultPath.length > 0}
				<button class="w-8 h-8 flex items-center justify-center rounded-full hover:bg-accent text-muted-foreground" onclick={navigateDriveDefaultBack} aria-label="Back">
					<ChevronLeft class="w-4 h-4" />
				</button>
			{/if}
			<div class="flex-1 min-w-0">
				<h2 class="text-base font-semibold leading-tight">Google Drive folder</h2>
				<p class="text-xs text-muted-foreground truncate">{driveDefaultPath.length ? driveDefaultPath.map((f) => f.name).join(' › ') : 'Pick the default folder for the Cloud source'}</p>
			</div>
			<button class="w-8 h-8 flex items-center justify-center rounded-full hover:bg-accent text-muted-foreground" onclick={() => (driveDefaultPickerOpen = false)} aria-label="Close">
				<X class="w-4 h-4" />
			</button>
		</div>
		<div class="flex-1 overflow-y-auto min-h-0">
			{#if driveDefaultLoading}
				<div class="flex items-center justify-center py-12"><div class="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin"></div></div>
			{:else if driveDefaultError}
				<div class="px-4 py-8 text-center space-y-3">
					<p class="text-sm text-destructive">{driveDefaultError}</p>
					<button class="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm border border-border hover:bg-accent" onclick={() => void loadDriveDefaultLevel()}>Retry</button>
				</div>
			{:else}
				{#if driveDefaultPath.length === 0}
					<button class="w-full flex items-center gap-3 px-4 py-3 border-b text-left hover:bg-accent" onclick={() => setDriveDefaultFolder(undefined)}>
						<div class="w-9 h-9 rounded-lg bg-muted/50 flex items-center justify-center"><Cloud class="w-4 h-4 text-muted-foreground" /></div>
						<div class="flex-1 min-w-0"><p class="text-sm font-medium">All files</p><p class="text-xs text-muted-foreground">Search entire Google Drive</p></div>
						{#if !musicSettings.driveFolderId}<span class="w-4 h-4 rounded-full border-2 border-primary bg-primary"></span>{/if}
					</button>
				{/if}
				{#if driveDefaultFolders.length === 0}
					<p class="text-center text-muted-foreground text-sm py-8 px-4">No sub-folders here</p>
				{:else}
					{#each driveDefaultFolders as folder}
						<button class="w-full flex items-center gap-3 px-4 py-3 border-b text-left hover:bg-accent" onclick={() => navigateDriveDefaultInto(folder)}>
							<div class="w-9 h-9 rounded-lg bg-primary/15 flex items-center justify-center"><Folder class="w-4 h-4 text-primary" /></div>
							<div class="flex-1 min-w-0"><p class="text-sm font-medium truncate">{folder.name}</p></div>
							{#if musicSettings.driveFolderId === folder.id}<span class="w-4 h-4 rounded-full border-2 border-primary bg-primary"></span>{/if}
						</button>
					{/each}
				{/if}
				<div class="px-4 py-3 border-t shrink-0 flex gap-2">
					<button class="flex-1 py-2 rounded-lg text-sm border border-border hover:bg-accent" onclick={() => (driveDefaultPickerOpen = false)}>Cancel</button>
					<button class="flex-1 py-2 rounded-lg text-sm bg-primary text-primary-foreground hover:bg-primary/90" onclick={() => setDriveDefaultFolder(driveDefaultPath.at(-1) ? { id: driveDefaultPath.at(-1)!.id, name: driveDefaultPath.at(-1)!.name, mimeType: 'application/vnd.google-apps.folder' } : undefined)}>
						Select{driveDefaultPath.length ? ` “${driveDefaultPath.at(-1)!.name}”` : ' all'}
					</button>
				</div>
			{/if}
		</div>
	</div>
</div>
{/if}

