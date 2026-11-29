// ICY (SHOUTcast / Icecast) inline metadata — the "now playing" title a stream
// publishes between chunks of audio.
//
// The bytes ride inside the MP3 payload, after every `icy-metaint` audio bytes:
//
//   [metaint audio bytes][1 length byte][length × 16 metadata bytes]
//
// A browser's <audio> element hides them, so the server endpoint
// (/api/radio/now-playing) requests the stream with `Icy-MetaData: 1` and these
// helpers do the parsing. Kept free of node:http so they stay unit-testable.

/** Parsed `icy-metaint` response header: audio bytes between metadata blocks. */
export function parseIcyMetaint(value: string | string[] | undefined | null): number | null {
	const raw = Array.isArray(value) ? value[0] : value;
	if (typeof raw !== 'string' || raw.trim() === '') return null;
	const parsed = Number(raw.trim());
	if (!Number.isFinite(parsed) || parsed <= 0) return null;
	return Math.trunc(parsed);
}

/**
 * Pull `StreamTitle` out of one metadata block such as
 * `StreamTitle='Sine - The Orient Sun';StreamUrl='…';`.
 *
 * The title is matched up to the `';` terminator so an apostrophe inside the
 * title ("Don't Stop") does not cut it short. A block whose title is empty (an
 * interstitial with no music data) yields null.
 */
export function extractStreamTitle(metadata: string): string | null {
	const terminated = /StreamTitle='(.*?)';/s.exec(metadata);
	const match = terminated ?? /StreamTitle='(.*)'/s.exec(metadata);
	const title = match?.[1]?.replace(/\0+/g, '').trim();
	return title ? title : null;
}

/** Outcome of looking for the first metadata block in a stream buffer. */
export type IcyTitleResult =
	/** Not enough bytes buffered yet — keep reading. */
	| { status: 'incomplete' }
	/** The metadata block arrived but carries no title (empty or interlude). */
	| { status: 'empty' }
	| { status: 'title'; title: string };

/**
 * Look for the first metadata block in a buffer that starts at the beginning of
 * the audio payload (offset 0 = first audio byte after the response headers).
 */
export function readFirstIcyTitle(buffer: Uint8Array, metaint: number): IcyTitleResult {
	if (buffer.length <= metaint) return { status: 'incomplete' };
	const blockLength = buffer[metaint] * 16;
	if (blockLength === 0) return { status: 'empty' };
	if (buffer.length < metaint + 1 + blockLength) return { status: 'incomplete' };
	const metadata = new TextDecoder().decode(buffer.subarray(metaint + 1, metaint + 1 + blockLength));
	const title = extractStreamTitle(metadata);
	return title ? { status: 'title', title } : { status: 'empty' };
}
