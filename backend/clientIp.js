// clientIp.js — who is calling, when a proxy is in front. ez standard v4: this
// file is the same in every ez app; change it in all of them or none.
//
// The rule, in order:
//
//   1. The socket peer is the truth. X-Forwarded-For is read only when that peer
//      is a trusted proxy (`TRUSTED_PROXIES`).
//   2. Behind a trusted proxy, the client is the rightmost X-Forwarded-For hop
//      that is not itself a trusted proxy. A client can only prepend entries, so
//      the leftmost one is the one it chose. When every hop is trusted (a LAN
//      caller behind a LAN proxy), the leftmost is the client. A malformed hop
//      stops the walk: the peer is used.
//   3. X-Real-IP is never read: a proxy that does not set it passes the client's
//      own value through.
//
// `TRUSTED_PROXIES` is a comma list of addresses, CIDR blocks (IPv4 or IPv6) and
// the word `private`, or `none`. Unset means `private`: 10/8, 172.16/12,
// 192.168/16, 127/8, ::1 and fc00::/7, so the app works behind a proxy on the
// same Docker network or LAN with nothing set.
//
// The result is for rate limits and logs only, never for an allow decision:
// local-only checks read the raw socket peer.

export const DEFAULT_TRUSTED_PROXIES = "private";

const PRIVATE_RANGES = [
	"10.0.0.0/8",
	"172.16.0.0/12",
	"192.168.0.0/16",
	"127.0.0.0/8",
	"::1/128",
	"fc00::/7",
];

/** `a.b.c.d` → 4 bytes, or null. */
function ipv4Bytes(text) {
	const parts = text.split(".");
	if (parts.length !== 4) return null;

	const bytes = new Uint8Array(4);

	for (let index = 0; index < 4; index++) {
		if (!/^\d{1,3}$/.test(parts[index])) return null;

		const value = Number(parts[index]);
		if (value > 255) return null;
		bytes[index] = value;
	}

	return bytes;
}

/** Any IPv6 spelling → 16 bytes, or null. `::` is expanded here. */
function ipv6Bytes(text) {
	let groups = text.toLowerCase();

	// An embedded IPv4 tail (`::ffff:172.18.0.36`) is two groups.
	if (groups.includes(".")) {
		const cut = groups.lastIndexOf(":");
		if (cut < 0) return null;

		const tail = ipv4Bytes(groups.slice(cut + 1));
		if (!tail) return null;

		groups = `${groups.slice(0, cut + 1)}${((tail[0] << 8) | tail[1]).toString(16)}:${(
			(tail[2] << 8) | tail[3]
		).toString(16)}`;
	}

	const halves = groups.split("::");
	if (halves.length > 2) return null;

	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - left.length - right.length;
	if (halves.length === 2 ? missing < 0 : missing !== 0) return null;

	const all = [...left, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...right];
	const bytes = new Uint8Array(16);

	for (let index = 0; index < 8; index++) {
		if (!/^[0-9a-f]{1,4}$/.test(all[index])) return null;

		const value = Number.parseInt(all[index], 16);
		bytes[index * 2] = value >> 8;
		bytes[index * 2 + 1] = value & 0xff;
	}

	return bytes;
}

/** `::ffff:1.2.3.4` → `1.2.3.4`; anything else trimmed. */
export function normalizeIp(value) {
	return String(value ?? "")
		.trim()
		.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
}

/**
 * An address as bytes. An IPv4-mapped IPv6 address (`::ffff:172.18.0.36`) is
 * the IPv4 address, because that is what an operator writes in the trust list.
 */
export function addressBytes(value) {
	const text = normalizeIp(value).toLowerCase();
	if (!text) return null;
	if (text.includes(":")) return ipv6Bytes(text);

	return ipv4Bytes(text);
}

/** `10.0.0.2` or `172.18.0.0/16` → `{ network, prefix }`, or null if unusable. */
function parseEntry(entry) {
	const [address, bits, extra] = entry.split("/");
	if (extra !== undefined) return null;

	const network = addressBytes(address);
	if (!network) return null;

	const width = network.length * 8;
	const prefix = bits === undefined ? width : Number(bits);
	if (bits === "" || !Number.isInteger(prefix) || prefix < 0 || prefix > width) return null;

	return { network, prefix };
}

function inRange(bytes, { network, prefix }) {
	if (bytes.length !== network.length) return false;

	const whole = Math.floor(prefix / 8);
	for (let index = 0; index < whole; index++) {
		if (bytes[index] !== network[index]) return false;
	}

	const spare = prefix % 8;
	if (spare === 0) return true;

	const mask = (0xff << (8 - spare)) & 0xff;

	return (bytes[whole] & mask) === (network[whole] & mask);
}

/** The effective setting: `TRUSTED_PROXIES`, or `private` when unset or blank. */
export function trustedProxySetting() {
	return String(process.env.TRUSTED_PROXIES ?? "").trim() || DEFAULT_TRUSTED_PROXIES;
}

/**
 * Parse a setting into ranges. Throws on a malformed entry: a typo that
 * silently trusts nothing (or everything) is worse than a failed start.
 */
export function parseTrustedProxies(raw) {
	const text = String(raw ?? "").trim();
	if (text.toLowerCase() === "none") return [];

	const ranges = [];

	for (const item of text.split(",")) {
		const entry = item.trim();
		if (!entry) continue;

		const word = entry.toLowerCase();
		if (word === "none") throw new Error(`TRUSTED_PROXIES: "none" must be the only value`);

		for (const part of word === "private" ? PRIVATE_RANGES : [entry]) {
			const range = parseEntry(part);
			if (!range) throw new Error(`TRUSTED_PROXIES: "${entry}" is not an address or CIDR block`);
			ranges.push(range);
		}
	}

	return ranges;
}

let cachedRaw;
let cachedList = [];

/** The trusted ranges, re-parsed only when the setting changes. */
export function trustedProxies() {
	const raw = trustedProxySetting();

	if (raw !== cachedRaw) {
		cachedList = parseTrustedProxies(raw);
		cachedRaw = raw;
	}

	return cachedList;
}

/**
 * Check the setting at startup and say what it is: call once before serving,
 * log the returned line at info. Throws on a malformed value.
 */
export function describeTrustedProxies() {
	trustedProxies();

	return `client IP: X-Forwarded-For is read from trusted proxies only (TRUSTED_PROXIES=${trustedProxySetting()})`;
}

export function isTrustedProxy(address) {
	const bytes = addressBytes(address);
	if (!bytes) return false;

	return trustedProxies().some((range) => inRange(bytes, range));
}

/**
 * The client address from the socket peer and the X-Forwarded-For value (a
 * string, or an array of header values). Undefined when there is no peer.
 */
export function resolveClientIp(peer, forwardedFor) {
	const socket = normalizeIp(peer);
	if (!socket) return undefined;
	if (!isTrustedProxy(socket)) return socket;

	const hops = [forwardedFor ?? []]
		.flat()
		.join(",")
		.split(",")
		.map((hop) => hop.trim())
		.filter(Boolean);

	let leftmost;

	for (let index = hops.length - 1; index >= 0; index--) {
		if (!addressBytes(hops[index])) return socket;

		const hop = normalizeIp(hops[index]);
		if (!isTrustedProxy(hop)) return hop;
		leftmost = hop;
	}

	return leftmost ?? socket;
}

/** Bun / Elysia: `clientIp(request, server)`. Undefined when there is no peer. */
export function clientIp(request, server) {
	return resolveClientIp(
		server?.requestIP?.(request)?.address,
		request?.headers?.get?.("x-forwarded-for"),
	);
}
