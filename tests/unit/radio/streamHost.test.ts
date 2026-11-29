import { describe, expect, it } from 'vitest';
import { isBlockedStreamHost } from '$lib/radio/streamHost';

describe('isBlockedStreamHost', () => {
	it('blocks loopback, LAN and link-local IPv4', () => {
		for (const host of [
			'127.0.0.1',
			'127.1.2.3',
			'0.0.0.0',
			'10.0.0.5',
			'172.16.0.1',
			'172.31.255.255',
			'192.168.1.10',
			'169.254.169.254',
			'100.64.0.1',
		]) {
			expect(isBlockedStreamHost(host), host).toBe(true);
		}
	});

	it('blocks IPv4 embedded in IPv6, whichever spelling arrives', () => {
		// `new URL()` normalises a bracketed literal to the hex form; Node reports
		// a socket's remoteAddress in the dotted form.
		expect(isBlockedStreamHost('::ffff:a9fe:a9fe')).toBe(true);
		expect(isBlockedStreamHost('::ffff:7f00:1')).toBe(true);
		expect(isBlockedStreamHost('::ffff:169.254.169.254')).toBe(true);
		expect(isBlockedStreamHost('::ffff:127.0.0.1')).toBe(true);
		expect(isBlockedStreamHost('::ffff:192.168.0.1')).toBe(true);
		// The form the endpoint actually receives from `new URL(...).hostname`.
		expect(isBlockedStreamHost('[::ffff:a9fe:a9fe]')).toBe(true);
	});

	it('blocks loopback by name and local-only suffixes', () => {
		for (const host of ['localhost', 'app.localhost', 'printer.local', 'db.internal']) {
			expect(isBlockedStreamHost(host), host).toBe(true);
		}
	});

	it('blocks IPv6 loopback, unique-local, link-local and multicast', () => {
		for (const host of ['::1', '::', 'fd00::1', 'fc00::1', 'fe80::1', 'ff02::1']) {
			expect(isBlockedStreamHost(host), host).toBe(true);
		}
	});

	it('blocks an empty host', () => {
		expect(isBlockedStreamHost('')).toBe(true);
	});

	it('allows public stations and public addresses', () => {
		for (const host of [
			'ice1.somafm.com',
			'stream.live.vc.bbcmedia.co.uk',
			'1.1.1.1',
			'8.8.8.8',
			'2606:4700:4700::1111',
		]) {
			expect(isBlockedStreamHost(host), host).toBe(false);
		}
	});
});
