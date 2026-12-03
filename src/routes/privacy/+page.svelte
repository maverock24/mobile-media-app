<script lang="ts">
	/**
	 * Published privacy policy. Play requires a public HTTPS URL for it, and this
	 * route prerenders to static HTML (src/routes/+layout.ts: prerender = true), so
	 * the text is readable with JavaScript disabled and by a crawler.
	 *
	 * The text here is the source of truth for what is published; the same draft
	 * lives in docs/play-store-submission.md for the console answers, so edit both
	 * together if the data flows change.
	 */
	const CONTACT_EMAIL = 'REPLACE-ME@example.com';
	const LAST_UPDATED = '3 December 2026';

	const sections = [
		{
			title: 'What stays on your device',
			body: `Your library index, playback positions, podcast subscriptions and progress, radio history,
				favourites, paired scenes, settings, and a short log of recent errors are stored locally on
				your device. Clearing the app's data or uninstalling it deletes all of it. The developer
				cannot read any of it.`,
		},
		{
			title: 'What is sent, and to whom',
			body: `When you search for podcasts, the search text is sent to Apple's iTunes Search API. When you
				search for a radio station, the search text is sent to the radio-browser directory. When you
				use the weather screen, the city you type and its coordinates are sent to Open-Meteo. Podcast
				feeds and radio streams are fetched from the publishers that host them. These requests pass
				through a proxy hosted on Netlify so the app can reach hosts that do not allow direct browser
				access; the proxy does not store your data.`,
		},
	];
</script>

<svelte:head>
	<title>Media Hub privacy policy</title>
	<meta name="description" content="How Media Hub handles your data: what stays on your device and what is sent to third parties." />
</svelte:head>

<main class="min-h-screen px-4 py-10">
	<article class="mx-auto max-w-2xl space-y-6 text-sm leading-relaxed">
		<header class="space-y-2">
			<h1 class="text-2xl font-semibold">Media Hub privacy policy</h1>
			<p class="text-xs text-muted-foreground">Last updated {LAST_UPDATED}</p>
		</header>

		<p>
			Media Hub is a media player for audio you already own: local files on your device, podcasts,
			internet radio, and music in your own Google Drive. It has no accounts, no advertising and no
			analytics.
		</p>

		{#each sections as section}
			<section class="space-y-2">
				<h2 class="text-base font-semibold">{section.title}</h2>
				<p>{section.body}</p>
			</section>
		{/each}

		<section class="space-y-2">
			<h2 class="text-base font-semibold">Google Drive</h2>
			<p>
				Connecting Drive uses Google Sign-In and requests access to your Drive files. The app reads
				only what it needs to list and play your audio, and it writes only when you ask it to upload,
				move or delete a file. Media Hub's use and transfer of information received from Google APIs
				to any other app will adhere to the
				<a
					class="text-primary underline"
					href="https://developers.google.com/terms/api-services-user-data-policy"
					rel="noopener noreferrer">Google API Services User Data Policy</a
				>, including the Limited Use requirements. You can revoke access at any time at
				<a class="text-primary underline" href="https://myaccount.google.com/permissions" rel="noopener noreferrer">
					myaccount.google.com/permissions</a
				>.
			</p>
		</section>

		<section class="space-y-2">
			<h2 class="text-base font-semibold">Children</h2>
			<p>Media Hub is not directed at children under 13.</p>
		</section>

		<section class="space-y-2">
			<h2 class="text-base font-semibold">Changes and contact</h2>
			<p>
				Material changes to this policy will be published at this URL. Questions:
				<a class="text-primary underline" href="mailto:{CONTACT_EMAIL}">{CONTACT_EMAIL}</a>.
			</p>
		</section>
	</article>
</main>
