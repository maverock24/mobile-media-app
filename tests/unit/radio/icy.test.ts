import { describe, expect, it } from 'vitest';
import {
	extractStreamTitle,
	parseIcyMetaint,
	readFirstIcyTitle,
} from '$lib/radio/icy';

/** Build one `metaint` audio run followed by a length-prefixed metadata block. */
function icyBuffer(metaint: number, metadata: string): Uint8Array {
	const bytes = new TextEncoder().encode(metadata);
	const padded = Math.ceil(bytes.length / 16) * 16;
	const out = new Uint8Array(metaint + 1 + padded);
	out.set(bytes, metaint + 1);
	out[metaint] = padded / 16;
	return out;
}

describe('parseIcyMetaint', () => {
	it('accepts the numeric header values servers send', () => {
		expect(parseIcyMetaint('16000')).toBe(16000);
		expect(parseIcyMetaint(' 45000 ')).toBe(45000);
		expect(parseIcyMetaint(['8192'])).toBe(8192);
	});

	it('rejects missing or unusable values', () => {
		expect(parseIcyMetaint(undefined)).toBeNull();
		expect(parseIcyMetaint(null)).toBeNull();
		expect(parseIcyMetaint('')).toBeNull();
		expect(parseIcyMetaint('0')).toBeNull();
		expect(parseIcyMetaint('-1')).toBeNull();
		expect(parseIcyMetaint('nope')).toBeNull();
	});
});

describe('extractStreamTitle', () => {
	it('reads the title and ignores the rest of the block', () => {
		expect(
			extractStreamTitle("StreamTitle='Sine - The Orient Sun';StreamUrl='https://example.test/a.jpg';")
		).toBe('Sine - The Orient Sun');
	});

	it('keeps an apostrophe inside the title', () => {
		expect(extractStreamTitle("StreamTitle='Don't Stop';StreamUrl='';")).toBe("Don't Stop");
	});

	it('falls back to the unquoted tail of a block without a terminator', () => {
		expect(extractStreamTitle("StreamTitle='Rilo Kiley - Close Call'\0\0\0")).toBe(
			'Rilo Kiley - Close Call'
		);
	});

	it('returns null for an empty title or a block without one', () => {
		expect(extractStreamTitle("StreamTitle='';")).toBeNull();
		expect(extractStreamTitle("StreamUrl='https://example.test/a.jpg';")).toBeNull();
		expect(extractStreamTitle('\0'.repeat(32))).toBeNull();
	});
});

describe('readFirstIcyTitle', () => {
	const metaint = 64;

	it('waits while only audio bytes have arrived', () => {
		expect(readFirstIcyTitle(new Uint8Array(metaint), metaint)).toEqual({ status: 'incomplete' });
	});

	it('waits while the metadata block is still truncated', () => {
		const full = icyBuffer(metaint, "StreamTitle='Sine - The Orient Sun';");
		const partial = full.subarray(0, metaint + 4);
		expect(readFirstIcyTitle(partial, metaint)).toEqual({ status: 'incomplete' });
	});

	it('returns the title once the block is complete', () => {
		const full = icyBuffer(metaint, "StreamTitle='Sine - The Orient Sun';StreamUrl='x';");
		expect(readFirstIcyTitle(full, metaint)).toEqual({
			status: 'title',
			title: 'Sine - The Orient Sun',
		});
	});

	it('reports an empty block as empty rather than incomplete', () => {
		const empty = new Uint8Array(metaint + 1);
		expect(readFirstIcyTitle(empty, metaint)).toEqual({ status: 'empty' });
	});

	it('reports a block that carries no StreamTitle as empty', () => {
		const full = icyBuffer(metaint, "StreamUrl='https://example.test/a.jpg';");
		expect(readFirstIcyTitle(full, metaint)).toEqual({ status: 'empty' });
	});
});
