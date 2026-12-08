// clientIp.test.js — ez standard v4 client-IP rule. Same file in every ez app;
// only the import path differs.
import { afterEach, describe, expect, test } from "bun:test";
import {
	clientIp,
	describeTrustedProxies,
	isTrustedProxy,
	parseTrustedProxies,
	resolveClientIp,
	trustedProxySetting,
} from "../clientIp.js";

const before = process.env.TRUSTED_PROXIES;

afterEach(() => {
	if (before === undefined) delete process.env.TRUSTED_PROXIES;
	else process.env.TRUSTED_PROXIES = before;
});

function trust(raw) {
	if (raw === undefined) delete process.env.TRUSTED_PROXIES;
	else process.env.TRUSTED_PROXIES = raw;
}

function caller(peer, headers = {}) {
	return [
		new Request("http://localhost/", { headers }),
		{ requestIP: () => (peer ? { address: peer } : null) },
	];
}

describe("TRUSTED_PROXIES", () => {
	test("unset or blank means private", () => {
		trust(undefined);
		expect(trustedProxySetting()).toBe("private");
		trust("  ");
		expect(trustedProxySetting()).toBe("private");
		expect(isTrustedProxy("172.18.0.5")).toBe(true);
		expect(isTrustedProxy("fd00::5")).toBe(true);
		expect(isTrustedProxy("203.0.113.5")).toBe(false);
	});

	test("none trusts nobody", () => {
		trust("none");
		expect(isTrustedProxy("127.0.0.1")).toBe(false);
	});

	test("a list trusts only its entries", () => {
		trust("172.18.0.5, 2001:db8::/32");
		expect(isTrustedProxy("172.18.0.5")).toBe(true);
		expect(isTrustedProxy("172.18.0.6")).toBe(false);
		expect(isTrustedProxy("2001:db8:1::9")).toBe(true);
		expect(isTrustedProxy("2001:db9::9")).toBe(false);
	});

	test("private can be combined with addresses", () => {
		expect(parseTrustedProxies("private, 203.0.113.10")).toHaveLength(7);
	});

	test("a malformed value is refused, not ignored", () => {
		for (const bad of [
			"not-an-ip",
			"10.0.0.0/99",
			"10.0.0.1, nope",
			"none, 10.0.0.1",
			"privat",
			"10.0.0.0/",
		]) {
			expect(() => parseTrustedProxies(bad)).toThrow();
		}
		trust("junk");
		expect(() => describeTrustedProxies()).toThrow();
	});

	test("the startup line names the effective setting", () => {
		trust(undefined);
		expect(describeTrustedProxies()).toContain("TRUSTED_PROXIES=private");
	});
});

describe("the caller's address", () => {
	test("a direct caller cannot pick its address", () => {
		trust(undefined);
		expect(clientIp(...caller("203.0.113.50", { "x-forwarded-for": "1.2.3.4" }))).toBe(
			"203.0.113.50",
		);
	});

	test("a trusted proxy's appended hop is the client", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.5", { "x-forwarded-for": "203.0.113.8" }))).toBe(
			"203.0.113.8",
		);
	});

	test("a hop the client prepended is skipped", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.5", { "x-forwarded-for": "1.1.1.1, 203.0.113.8" }))).toBe(
			"203.0.113.8",
		);
	});

	test("chained trusted proxies are walked past", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.5", { "x-forwarded-for": "203.0.113.8, 10.0.0.9" }))).toBe(
			"203.0.113.8",
		);
	});

	test("when every hop is trusted, the leftmost is the client", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.5", { "x-forwarded-for": "192.168.1.20, 10.0.0.9" }))).toBe(
			"192.168.1.20",
		);
	});

	test("a malformed hop stops the walk at the peer", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.5", { "x-forwarded-for": "203.0.113.8, junk" }))).toBe(
			"172.18.0.5",
		);
	});

	test("X-Real-IP is never read", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.5", { "x-real-ip": "203.0.113.9" }))).toBe("172.18.0.5");
		expect(
			clientIp(
				...caller("172.18.0.5", { "x-real-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.8" }),
			),
		).toBe("203.0.113.8");
	});

	test("a trusted peer with no header is the client", () => {
		trust(undefined);
		expect(clientIp(...caller("172.18.0.1"))).toBe("172.18.0.1");
	});

	test("IPv4-mapped peers and hops are unmapped", () => {
		trust("172.18.0.0/16");
		expect(
			clientIp(...caller("::ffff:172.18.0.5", { "x-forwarded-for": "::ffff:203.0.113.8" })),
		).toBe("203.0.113.8");
		expect(clientIp(...caller("::ffff:198.51.100.7", { "x-forwarded-for": "203.0.113.8" }))).toBe(
			"198.51.100.7",
		);
	});

	test("IPv6 proxies and clients", () => {
		trust(undefined);
		expect(clientIp(...caller("fd00::5", { "x-forwarded-for": "2001:db8::7" }))).toBe(
			"2001:db8::7",
		);
	});

	test("with none, headers are ignored even from private peers", () => {
		trust("none");
		expect(clientIp(...caller("172.18.0.5", { "x-forwarded-for": "203.0.113.8" }))).toBe(
			"172.18.0.5",
		);
	});

	test("with a list, other private peers are not proxies", () => {
		trust("172.18.0.5");
		expect(clientIp(...caller("192.168.1.9", { "x-forwarded-for": "203.0.113.8" }))).toBe(
			"192.168.1.9",
		);
	});

	test("no peer means no address rather than a guess", () => {
		trust(undefined);
		expect(clientIp(...caller(null, { "x-forwarded-for": "203.0.113.8" }))).toBeUndefined();
	});

	test("resolveClientIp takes node:http style values", () => {
		trust(undefined);
		expect(resolveClientIp("::ffff:172.18.0.5", "1.1.1.1, 203.0.113.8")).toBe("203.0.113.8");
		expect(resolveClientIp("172.18.0.5", ["1.1.1.1", "203.0.113.8"])).toBe("203.0.113.8");
		expect(resolveClientIp("172.18.0.5", undefined)).toBe("172.18.0.5");
	});
});
