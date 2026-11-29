import http from 'node:http';
import https from 'node:https';
import { json, type RequestHandler } from '@sveltejs/kit';
import { parseIcyMetaint, readFirstIcyTitle } from '$lib/radio/icy';
import { isBlockedStreamHost } from '$lib/radio/streamHost';

// Reads the current track ("now playing") out of a radio stream's ICY metadata.
// The browser cannot see those bytes, so the Radio view polls this endpoint
// while a station plays and shows the result under the station name.
export const prerender = false;

const MAX_REDIRECTS = 3;
/** Hard deadline for the whole read, redirects included. A live stream never
 *  ends on its own, so a socket-idle timeout is not enough: a station trickling
 *  one byte at a time would hold the request open. */
const DEADLINE_MS = 6000;
/** Stop reading once this many stream bytes have arrived without a title. */
const MAX_BYTES = 512 * 1024;
const CACHE_CONTROL = 'public, max-age=20';
const USER_AGENT = 'MobileMediaApp/1.0 (radio now-playing)';

function nowPlaying(body: { title: string | null }, status = 200) {
	return json(body, {
		status,
		headers: {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Methods': 'GET, OPTIONS',
			'Access-Control-Allow-Headers': 'Content-Type',
			'Cache-Control': status === 200 ? CACHE_CONTROL : 'no-store',
		},
	});
}

/**
 * Read the first ICY metadata block from a stream, following redirects, and
 * give up after DEADLINE_MS or when the caller goes away.
 * Resolves `null` when the station publishes no title (HLS-only streams, the
 * BBC's redirecting endpoints, or a slow server).
 */
function readIcyTitle(target: URL, signal: AbortSignal, redirectsLeft = MAX_REDIRECTS): Promise<string | null> {
	return new Promise((resolve) => {
		let settled = false;
		let deadline: ReturnType<typeof setTimeout> | null = null;

		const finish = (title: string | null) => {
			if (settled) return;
			settled = true;
			if (deadline) clearTimeout(deadline);
			signal.removeEventListener('abort', onAbort);
			resolve(title);
		};

		const transport = target.protocol === 'http:' ? http : https;
		const request = transport.get(
			target,
			{
				headers: {
					'User-Agent': USER_AGENT,
					Accept: '*/*',
					'Icy-MetaData': '1',
					Connection: 'close',
				},
			},
			(response) => {
				const status = response.statusCode ?? 0;
				const location = response.headers.location;

				if (status >= 300 && status < 400 && location) {
					response.destroy();
					if (redirectsLeft <= 0) {
						finish(null);
						return;
					}
					let next: URL;
					try {
						next = new URL(location, target);
					} catch {
						finish(null);
						return;
					}
					if (next.protocol !== 'http:' && next.protocol !== 'https:') {
						finish(null);
						return;
					}
					if (isBlockedStreamHost(next.hostname)) {
						finish(null);
						return;
					}
					void readIcyTitle(next, signal, redirectsLeft - 1).then(finish);
					return;
				}

				// A DNS name can point anywhere; verify the socket we actually reached.
				const remoteAddress = response.socket?.remoteAddress;
				if (remoteAddress && isBlockedStreamHost(remoteAddress)) {
					response.destroy();
					finish(null);
					return;
				}

				const metaint = parseIcyMetaint(response.headers['icy-metaint']);
				if (metaint === null || status < 200 || status >= 300) {
					response.destroy();
					finish(null);
					return;
				}

				let buffered = new Uint8Array(0);
				response.on('data', (chunk: Buffer) => {
					if (settled) return;
					const grown = new Uint8Array(buffered.length + chunk.length);
					grown.set(buffered);
					grown.set(chunk, buffered.length);
					buffered = grown;

					const result = readFirstIcyTitle(buffered, metaint);
					if (result.status === 'incomplete') {
						if (buffered.length > MAX_BYTES) {
							response.destroy();
							finish(null);
						}
						return;
					}
					response.destroy();
					finish(result.status === 'title' ? result.title : null);
				});
				response.on('error', () => finish(null));
				response.on('end', () => finish(null));
			},
		);

		function onAbort() {
			request.destroy();
			finish(null);
		}

		deadline = setTimeout(() => {
			request.destroy();
			finish(null);
		}, DEADLINE_MS);
		request.on('error', () => finish(null));

		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

export const OPTIONS: RequestHandler = async () =>
	new Response(null, {
		headers: {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Methods': 'GET, OPTIONS',
			'Access-Control-Allow-Headers': 'Content-Type',
		},
	});

export const GET: RequestHandler = async ({ url, request }) => {
	const streamUrl = url.searchParams.get('url')?.trim() ?? '';
	if (!streamUrl) return nowPlaying({ title: null }, 400);

	let target: URL;
	try {
		target = new URL(streamUrl);
	} catch {
		return nowPlaying({ title: null }, 400);
	}
	if (target.protocol !== 'http:' && target.protocol !== 'https:') {
		return nowPlaying({ title: null }, 400);
	}
	if (isBlockedStreamHost(target.hostname)) {
		return nowPlaying({ title: null }, 400);
	}

	return nowPlaying({ title: await readIcyTitle(target, request.signal) });
};
