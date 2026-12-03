<script lang="ts">
	import '../app.css';
	import favicon from '$lib/assets/favicon.svg';
	import AuroraBackground from '$lib/components/AuroraBackground.svelte';
	import { Capacitor } from '@capacitor/core';
	import { ScreenDim } from '$lib/native/screen-dim';
	import { appSettings } from '$lib/stores/settings.svelte';
	import { onMount } from 'svelte';
	let { children } = $props();

	// ── Screen dimmer – Android native only ──
	// Enables/disables the native dim overlay in sync with lifecycle and settings.
	function applyScreenDim() {
		if (!Capacitor.isNativePlatform()) return;
		if (appSettings.screenDimDelay > 0) {
			const delayMs = appSettings.screenDimDelay * 1000;
			ScreenDim.enable({ delayMs }).catch(() => {});
		} else {
			ScreenDim.disable().catch(() => {});
		}
	}

	function enableScreenDim() {
		if (!Capacitor.isNativePlatform()) return;
		if (appSettings.screenDimDelay > 0) {
			const delayMs = appSettings.screenDimDelay * 1000;
			ScreenDim.enable({ delayMs }).catch(() => {});
		}
	}

	function disableScreenDim() {
		if (!Capacitor.isNativePlatform()) return;
		ScreenDim.disable().catch(() => {});
	}

	// ── Inactivity reporting ──
	// The native plugin only observes MotionEvents, and the soft keyboard is a
	// separate window that never delivers touches to the app — so typing would not
	// reset the timer and the screen dimmed mid-sentence. Report web-layer activity
	// (typing, scrolling, taps) as well. Throttled to one bridge call per window,
	// with a trailing call so the last event of a burst still pushes the deadline out.
	const ACTIVITY_THROTTLE_MS = 250;
	let lastActivityNotifyAt = 0;
	let activityTrailingTimer: ReturnType<typeof setTimeout> | null = null;

	function reportScreenDimActivity() {
		if (!Capacitor.isNativePlatform()) return;
		if (appSettings.screenDimDelay <= 0) return;
		const elapsed = Date.now() - lastActivityNotifyAt;
		if (elapsed >= ACTIVITY_THROTTLE_MS) {
			lastActivityNotifyAt = Date.now();
			ScreenDim.notifyActivity().catch(() => {});
			return;
		}
		if (activityTrailingTimer !== null) return;
		activityTrailingTimer = setTimeout(() => {
			activityTrailingTimer = null;
			lastActivityNotifyAt = Date.now();
			ScreenDim.notifyActivity().catch(() => {});
		}, ACTIVITY_THROTTLE_MS - elapsed);
	}

	// Capture phase so inner scroll containers and inputs are observed even when a
	// component stops propagation. All handlers are passive — none consume the event.
	const ACTIVITY_EVENTS: (keyof DocumentEventMap)[] = [
		'pointerdown', 'touchstart', 'keydown', 'keyup',
		'beforeinput', 'input', 'compositionupdate', 'wheel', 'scroll'
	];

	function trackScreenDimActivity(): () => void {
		if (!Capacitor.isNativePlatform()) return () => {};
		const options: AddEventListenerOptions = { capture: true, passive: true };
		for (const type of ACTIVITY_EVENTS) {
			document.addEventListener(type, reportScreenDimActivity, options);
		}
		return () => {
			if (activityTrailingTimer !== null) {
				clearTimeout(activityTrailingTimer);
				activityTrailingTimer = null;
			}
			for (const type of ACTIVITY_EVENTS) {
				document.removeEventListener(type, reportScreenDimActivity, options);
			}
		};
	}

	// ── React to setting changes (user adjusts dim delay or turns it off) ──
	$effect(() => {
		void appSettings.screenDimDelay; // read the reactive value so $effect re-runs on change
		applyScreenDim();
	});

	// Signal to Playwright tests that SvelteKit has fully hydrated.
	// Tests can wait for body[data-hydrated] before interacting with the app.
	onMount(() => {
		document.body.dataset.hydrated = '1';

		// Tell Android the shell has hydrated, so reportFullyDrawn() marks the
		// first frame the user can actually interact with (not the WebView's first frame).
		if (Capacitor.isNativePlatform()) {
			ScreenDim.reportFullyDrawn().catch(() => {});
		}

		// Initial dimmer setup
		applyScreenDim();
		const stopTrackingActivity = trackScreenDimActivity();

		// ── Lifecycle: disable dimmer when app goes to background, re-enable on return ──
		// Capacitor fires 'pause'/'resume' on Android activity lifecycle changes.
		// Web falls back to visibilitychange for browser tab focus tracking.
		const handlePause = () => disableScreenDim();
		const handleResume = () => enableScreenDim();
		const handleVisibilityChange = () => {
			if (document.visibilityState === 'visible') {
				enableScreenDim();
			} else {
				disableScreenDim();
			}
		};

		if (Capacitor.isNativePlatform()) {
			document.addEventListener('pause', handlePause);
			document.addEventListener('resume', handleResume);
		} else {
			document.addEventListener('visibilitychange', handleVisibilityChange);
		}

		return () => {
			stopTrackingActivity();
			document.removeEventListener('pause', handlePause);
			document.removeEventListener('resume', handleResume);
			document.removeEventListener('visibilitychange', handleVisibilityChange);
		};
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
	<title>Media Hub</title>
</svelte:head>

<AuroraBackground />
{@render children()}
