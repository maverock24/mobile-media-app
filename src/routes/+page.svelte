<script lang="ts">
	import { onMount } from 'svelte';
	import Mp3PlayerView from '$lib/components/views/Mp3PlayerView.svelte';
	import PodcastView from '$lib/components/views/PodcastView.svelte';
	import RadioView from '$lib/components/views/RadioView.svelte';
	import WeatherView from '$lib/components/views/WeatherView.svelte';
	import SettingsView from '$lib/components/views/SettingsView.svelte';
	import PairsView from '$lib/components/views/PairsView.svelte';
	import MiniPlayer from '$lib/components/ui/MiniPlayer.svelte';
	import YoutubePanel from '$lib/components/ui/YoutubePanel.svelte';
	import ToastContainer from '$lib/components/ui/ToastContainer.svelte';
	import { initSleepTimer } from '$lib/stores/sleepTimer.svelte';
	import { appSettings } from '$lib/stores/settings.svelte';
	import { initMediaEngine, mediaEngine } from '$lib/stores/mediaEngine.svelte';
	import { triggerTabHaptic } from '$lib/native/haptics';
	import {
		recordConsoleError,
		runtimeDiagnostics,
		recordUnhandledRejection,
		recordWindowErrorEvent,
	} from '$lib/stores/runtimeDiagnostics.svelte';
	import { addToast } from '$lib/stores/toastStore.svelte';
	import { closeYoutubePanel, openYoutubePanel, youtubePanel } from '$lib/stores/youtubePanel.svelte';
	import { takeCrashedSavePhase } from '$lib/youtube/saveMarker';
	import { Music, Mic2, Radio, Cloud, Settings2, Youtube } from 'lucide-svelte';
	import { checkForAndroidUpdate } from '$lib/utils/androidUpdate';
	import { getJSON, setJSON } from '$lib/utils/storage';

	type Tab = 'music' | 'podcasts' | 'radio' | 'weather' | 'settings';
	const NAVIGATION_STATE_KEY = 'navigation-state';
	/** The `recordedAt` of the last runtime error the user has been told about.
	 *  Persisted (not session-scoped) so the notice appears once per error rather
	 *  than once per process start: a crash or a cold start wipes sessionStorage,
	 *  which is why this toast came back every single launch. */
	const RUNTIME_ERROR_NOTICE_KEY = 'runtime-error-notice-acknowledged';
	const DEFAULT_TAB: Tab = 'music';
	const DRIVE_MODE_TABS: Tab[] = ['music', 'podcasts', 'radio', 'settings'];

	let activeTab = $state<Tab>(DEFAULT_TAB);

	function setActiveTab(nextTab: Tab) {
		if (activeTab === nextTab) return;
		activeTab = nextTab;
		void triggerTabHaptic();
	}

	function navigateToTab(tab: string) {
		if (!isTab(tab)) return;
		setActiveTab(tab);
	}

	// ── Music view sub-tabs (A / B / Pairs / YouTube) ──────────
	// The music view owns four tabs: Deck A, Deck B, the saved Pairs scenes
	// and the YouTube panel. Deck A is the default selection. Deck selection
	// is *derived* from the engine's active deck and the YouTube panel's open
	// state, so the MiniPlayer deck toggle and external YouTube requests
	// (favorites, now-playing taps) stay reflected here without a second
	// source of truth. The Pairs tab is a separate flag because it is not a
	// deck: `activeMusicDeck` keeps meaning "which deck the music controls
	// act on", so selecting Pairs must not move it. YouTube wins by
	// precedence, so every non-YouTube branch closes the panel.
	type MusicSubTab = 'A' | 'B' | 'pairs' | 'youtube';
	let musicPairsTab = $state(false);
	const musicSubTab = $derived<MusicSubTab>(
		youtubePanel.open ? 'youtube' : musicPairsTab ? 'pairs' : mediaEngine.activeMusicDeck
	);

	function selectMusicSubTab(tab: MusicSubTab) {
		if (musicSubTab === tab) return;
		if (tab === 'youtube') {
			openYoutubePanel();
		} else {
			musicPairsTab = tab === 'pairs';
			if (tab !== 'pairs') mediaEngine.activeMusicDeck = tab;
			closeYoutubePanel();
		}
		void triggerTabHaptic();
	}

	// Publish the visible view so each source (decks, YouTube, podcast, radio) can
	// hand the MiniPlayer transport to whichever one is on screen.
	$effect(() => {
		mediaEngine.activeView = activeTab === 'music' ? `music:${musicSubTab}` : activeTab;
	});

	function isTab(value: unknown): value is Tab {
		return value === 'music' || value === 'podcasts' || value === 'radio'
			|| value === 'weather' || value === 'settings';
	}

	function readSavedTab(): Tab {
		if (typeof localStorage === 'undefined') return DEFAULT_TAB;
		try {
			const parsed = JSON.parse(localStorage.getItem(NAVIGATION_STATE_KEY) ?? '{}') as { activeTab?: unknown };
			if (parsed.activeTab === 'mixer') {
				localStorage.removeItem(NAVIGATION_STATE_KEY);
				return DEFAULT_TAB;
			}
			return isTab(parsed.activeTab) ? parsed.activeTab : DEFAULT_TAB;
		} catch {
			return DEFAULT_TAB;
		}
	}

	onMount(() => {
		activeTab = readSavedTab();
		initSleepTimer();
		initMediaEngine();
		void checkForAndroidUpdate();

		const lastRuntimeError = runtimeDiagnostics.lastRuntimeError;
		if (lastRuntimeError && lastRuntimeError.recordedAt > getJSON(RUNTIME_ERROR_NOTICE_KEY, 0)) {
			addToast({
				message: 'Something went wrong last time. Details are in Settings > Data & Storage.',
				type: 'warning',
				autoDismissMs: 5000,
			});
			setJSON(RUNTIME_ERROR_NOTICE_KEY, lastRuntimeError.recordedAt);
		}

		// A native crash during an MP3 save leaves no error; report the step it died in.
		const crashedSavePhase = takeCrashedSavePhase();
		if (crashedSavePhase) {
			addToast({
				message: `The last MP3 save stopped during ${crashedSavePhase}.`,
				type: 'warning',
				autoDismissMs: 10000,
			});
		}

		const onWindowError = (event: ErrorEvent) => {
			recordWindowErrorEvent(event, activeTab);
		};
		const onUnhandledRejection = (event: PromiseRejectionEvent) => {
			recordUnhandledRejection(event.reason, activeTab);
		};
		const originalConsoleError = console.error.bind(console);
		console.error = (...args: unknown[]) => {
			recordConsoleError(args, activeTab);
			originalConsoleError(...args);
		};

		window.addEventListener('error', onWindowError);
		window.addEventListener('unhandledrejection', onUnhandledRejection);

		return () => {
			console.error = originalConsoleError;
			window.removeEventListener('error', onWindowError);
			window.removeEventListener('unhandledrejection', onUnhandledRejection);
		};
	});

	$effect(() => {
		if (typeof localStorage === 'undefined') return;
		localStorage.setItem(NAVIGATION_STATE_KEY, JSON.stringify({ activeTab }));
	});

	$effect(() => {
		if (typeof document === 'undefined') return;
		document.body.classList.toggle('drive-mode', appSettings.driveMode);
		document.documentElement.classList.toggle('drive-mode', appSettings.driveMode);
		document.body.classList.toggle('reduced-motion', appSettings.reducedMotion);
		document.documentElement.classList.toggle('reduced-motion', appSettings.reducedMotion);
		return () => {
			document.body.classList.remove('drive-mode');
			document.documentElement.classList.remove('drive-mode');
			document.body.classList.remove('reduced-motion');
			document.documentElement.classList.remove('reduced-motion');
		};
	});

	const tabs = $derived.by((): { id: Tab; label: string; icon: typeof Music }[] => {
		if (appSettings.driveMode) {
			return [
				{ id: 'music', label: 'Music', icon: Music },
				{ id: 'podcasts', label: 'Podcasts', icon: Mic2 },
				{ id: 'radio', label: 'Radio', icon: Radio },
				{ id: 'settings', label: 'Settings', icon: Settings2 }
			];
		}

		return [
			{ id: 'music',    label: 'Music',    icon: Music },
			{ id: 'podcasts', label: 'Podcasts', icon: Mic2 },
			{ id: 'radio',    label: 'Radio',    icon: Radio },
			{ id: 'weather',  label: 'Weather',  icon: Cloud },
			{ id: 'settings', label: 'Settings', icon: Settings2 }
		];
	});

	$effect(() => {
		if (!appSettings.driveMode) return;
		if (!DRIVE_MODE_TABS.includes(activeTab)) {
			activeTab = 'music';
		}
	});

	// ── Swipe left/right to navigate between tabs ────────────────

</script>

<div class="drive-mode-shell flex flex-col h-dvh w-full min-w-0 overflow-hidden relative sm:mx-auto sm:h-[calc(100dvh-2rem)] sm:max-w-3xl sm:rounded-3xl sm:border sm:border-border sm:bg-background/90 sm:shadow-2xl sm:backdrop-blur-xl lg:max-w-5xl" style="z-index:1;">
	{#if appSettings.mediaControlsPosition === 'top'}
		<MiniPlayer activeTab={activeTab} position="top" onNavigateTo={navigateToTab} />
	{/if}

	<!-- Content -->
	<main class="flex-1 overflow-hidden relative" style="contain: layout style;">
		<!--
			Both music decks are ALWAYS mounted so they can play
			simultaneously (Deck B can mix with podcast/radio, both
			decks can play at the same time). class:hidden (display:none)
			does NOT pause audio — the <audio> elements keep playing.
			Which deck's UI is visible is controlled by the A / B / YouTube
			sub-tabs (musicSubTab), which follows mediaEngine.activeMusicDeck
			and youtubePanel.open so the MiniPlayer deck toggle and external
			YouTube requests stay in sync.
		-->
		<div class="absolute inset-0 overflow-hidden flex flex-col" class:hidden={activeTab !== 'music'}>
			<!-- A / B / Pairs / YouTube sub-tabs — Deck A is the default selection -->
			<div class="flex shrink-0 border-b bg-background/95 backdrop-blur-sm" role="tablist" aria-label="Music player">
				<button
					role="tab"
					aria-selected={musicSubTab === 'A'}
					class="flex-1 py-2.5 text-xs font-semibold tracking-wide transition-colors {musicSubTab === 'A' ? 'text-primary border-b-2 border-primary' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => selectMusicSubTab('A')}
				>A</button>
				<button
					role="tab"
					aria-selected={musicSubTab === 'B'}
					class="flex-1 py-2.5 text-xs font-semibold tracking-wide transition-colors {musicSubTab === 'B' ? 'text-primary border-b-2 border-primary' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => selectMusicSubTab('B')}
				>B</button>
				<button
					role="tab"
					aria-selected={musicSubTab === 'pairs'}
					class="flex-1 py-2.5 text-xs font-semibold tracking-wide transition-colors {musicSubTab === 'pairs' ? 'text-primary border-b-2 border-primary' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => selectMusicSubTab('pairs')}
				>Pairs</button>
				<button
					role="tab"
					aria-selected={musicSubTab === 'youtube'}
					class="flex-1 py-2.5 text-xs font-semibold tracking-wide transition-colors {musicSubTab === 'youtube' ? 'text-primary border-b-2 border-primary' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => selectMusicSubTab('youtube')}
				>
					<Youtube class="w-4 h-4 text-red-500 inline-block" /> YouTube
				</button>
			</div>
			<div class="relative flex-1 min-h-0">
				<div class="absolute inset-0" class:hidden={musicSubTab !== 'A'}>
					<Mp3PlayerView deck="A" {activeTab} visible={activeTab === 'music' && musicSubTab === 'A'} />
				</div>
				<div class="absolute inset-0" class:hidden={musicSubTab !== 'B'}>
					<Mp3PlayerView deck="B" {activeTab} visible={activeTab === 'music' && musicSubTab === 'B'} />
				</div>
				<!-- Always mounted, like the decks, so a future scene list keeps its state. -->
				<div class="absolute inset-0" class:hidden={musicSubTab !== 'pairs'}>
					<PairsView />
				</div>

				<!--
					Rendered once, at the shell level, rather than inside Mp3PlayerView.
					Mp3PlayerView exists twice (one instance per music deck) and keeps its
					<audio> element alive while hidden, so mounting the panel there would
					create two YouTube audio elements. It self-gates on youtubePanel.open,
					and its own audio element stays mounted while closed so playback
					continues and the MiniPlayer can drive it. It lives inside the music
					content area — below the sub-tab bar — so the A / B / YouTube tabs
					remain visible and clickable while the panel is open.
				-->
				<YoutubePanel />
			</div>
		</div>
		<div class="absolute inset-0 overflow-hidden" class:hidden={activeTab !== 'podcasts'}>
			<PodcastView />
		</div>
		<div class="absolute inset-0 overflow-hidden" class:hidden={activeTab !== 'radio'}>
			<RadioView />
		</div>
		{#if activeTab === 'weather'}
			<div class="absolute inset-0 overflow-y-auto">
				<WeatherView />
			</div>
		{:else if activeTab === 'settings'}
			<div class="absolute inset-0 overflow-y-auto">
				<SettingsView />
			</div>
		{/if}

	</main>

	<!-- Mini-player: shown whenever music, podcast, or radio playback is active -->
	{#if appSettings.mediaControlsPosition !== 'top'}
		<MiniPlayer activeTab={activeTab} position="bottom" onNavigateTo={navigateToTab} />
	{/if}

	<!-- Toast notifications -->
	<ToastContainer />

	<!-- Bottom Tab Bar -->
	<div class="border-t bg-background/95 backdrop-blur-sm safe-area-inset-bottom" role="tablist" aria-label="Navigation">
		<div class="flex">
			{#each tabs as tab}
				{@const Icon = tab.icon}
				<button
					role="tab"
					aria-selected="{activeTab === tab.id}"
					aria-label="{tab.label}"
					class="nav-tab-button flex-1 flex flex-col items-center justify-center py-2 gap-1 transition-colors {activeTab === tab.id ? 'nav-tab-button-active text-primary' : 'text-muted-foreground hover:text-foreground'}"
					onclick={() => setActiveTab(tab.id)}
				>
					<div class="relative">
						<Icon class="w-6 h-6" />
						{#if activeTab === tab.id}
							<div class="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-primary"></div>
						{/if}
					</div>
					<span class="text-xs font-semibold tracking-[0.02em] leading-none">{tab.label}</span>
				</button>
			{/each}
		</div>
	</div>
</div>
