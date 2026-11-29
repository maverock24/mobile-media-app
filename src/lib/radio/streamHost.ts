// SSRF guard for the radio now-playing endpoint.
//
// /api/radio/now-playing takes a stream URL from the client and opens a TCP
// connection to it. Without a policy, that turns the deployment (and a dev
// server, which sits on the operator's own machine) into a proxy for anything
// it can reach: cloud metadata endpoints, the LAN, localhost admin ports.
//
// It lives in its own module so the table of blocked forms can be unit-tested;
// the endpoint is otherwise the only caller.
import { isIP } from 'node:net';

function isPrivateIPv4(octets: number[]): boolean {
	const [a, b] = octets;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

/**
 * Unwrap an IPv4-mapped IPv6 address so it runs through the IPv4 rules.
 * Both spellings reach us: `::ffff:127.0.0.1` (what Node reports as a socket's
 * remoteAddress) and `::ffff:7f00:1` (what `new URL()` normalises a bracketed
 * literal to).
 */
function mappedIPv4(host: string): number[] | null {
	const dotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (dotted) return dotted.slice(1).map(Number);
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
	if (hex) {
		const high = parseInt(hex[1], 16);
		const low = parseInt(hex[2], 16);
		return [high >> 8, high & 0xff, low >> 8, low & 0xff];
	}
	return null;
}

/** True when a stream host must not be dialled (loopback, LAN, link-local, ULA). */
export function isBlockedStreamHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
	if (host === '') return true;
	if (host === 'localhost' || host.endsWith('.localhost')) return true;
	if (host.endsWith('.local') || host.endsWith('.internal')) return true;

	const version = isIP(host);
	if (version === 4) return isPrivateIPv4(host.split('.').map(Number));
	if (version === 6) {
		const mapped = mappedIPv4(host);
		if (mapped) return isPrivateIPv4(mapped);
		return (
			host === '::' ||
			host === '::1' ||
			/^f[cd]/.test(host) ||     // unique local addresses fc00::/7
			/^fe[89ab]/.test(host) ||  // link-local fe80::/10
			/^ff/.test(host)           // multicast
		);
	}
	return false;
}
