// The real request code against local servers. Other files replace ../http.js
// with a mock, and Bun keeps that for the whole run: the query loads the real one.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { saveBody } from "../downloader.js";
import { http } from "../http.js?real";
import { safeFetch } from "../utils.js";

const seen = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eziarr-http-"));
let server;
let base;

beforeAll(() => {
	server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			seen.push({
				method: req.method,
				path: url.pathname,
				query: decodeURIComponent(url.search),
				host: req.headers.get("host"),
				type: req.headers.get("content-type"),
				key: req.headers.get("x-api-key"),
				auth: req.headers.get("authorization"),
				body: await req.text(),
			});
			if (url.pathname === "/missing") return Response.json({ message: "nope" }, { status: 404 });
			if (url.pathname === "/slow") await Bun.sleep(1000);
			if (url.pathname === "/moved") return Response.redirect("/internal", 302);
			if (url.pathname === "/text") return new Response("plain");
			if (url.pathname === "/empty") return new Response(null, { status: 200 });
			return new Response('{"ok":true}', { headers: { "content-type": "text/plain" } });
		},
	});
	base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
	server.stop(true);
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("http", () => {
	it("sends JSON and parses the answer whatever its content type", async () => {
		const res = await http.post(`${base}/command`, { name: "x" }, { headers: { "X-Api-Key": "k" } });
		expect(res).toEqual({ status: 200, data: { ok: true } });
		expect(seen.at(-1)).toMatchObject({
			method: "POST",
			type: "application/json",
			key: "k",
			body: '{"name":"x"}',
		});
	});

	it("adds parameters, lists as key[], and skips empty ones", async () => {
		await http.get(`${base}/s?a=1`, {
			params: { fl: ["x", "y"], page: 2, none: null, undef: undefined },
		});
		expect(seen.at(-1)).toMatchObject({ query: "?a=1&fl[]=x&fl[]=y&page=2", type: null, body: "" });
	});

	it("keeps a login given in the address", async () => {
		await http.get(base.replace("//", "//us%40er:p%3Ass@"));
		expect(seen.at(-1).auth).toBe(`Basic ${btoa("us@er:p:ss")}`);
	});

	it("returns text and empty answers as they are", async () => {
		expect((await http.get(`${base}/text`)).data).toBe("plain");
		expect((await http.delete(`${base}/empty`)).data).toBe("");
	});

	it("throws with the status on a 404, and on a timeout", async () => {
		const err = await http.get(`${base}/missing`).catch((e) => e);
		expect(err.message).toBe("Request failed with status code 404");
		expect(err.response).toEqual({ status: 404, data: { message: "nope" } });
		await expect(http.get(`${base}/slow`, { timeout: 50 })).rejects.toThrow();
	});
});

describe("safeFetch", () => {
	it("refuses an internal address without connecting", async () => {
		const before = seen.length;
		for (const host of ["localhost", "127.0.0.1", "[::ffff:127.0.0.1]"])
			await expect(safeFetch(`http://${host}:${server.port}/`)).rejects.toThrow("SSRF Blocked");
		await Bun.sleep(50);
		expect(seen.length).toBe(before);
	});

	it("connects to the address that was checked, under the original name", async () => {
		// files.invalid never resolves, so only the checked address can answer.
		const res = await safeFetch(`http://files.invalid:${server.port}/a`, {}, async () => "127.0.0.1");
		expect(res.status).toBe(200);
		expect(seen.at(-1)).toMatchObject({ path: "/a", host: `files.invalid:${server.port}` });
	});

	it("does not follow a redirect", async () => {
		const res = await safeFetch(`http://files.invalid:${server.port}/moved`, {}, async () => "127.0.0.1");
		expect(res.status).toBe(302);
		expect(seen.at(-1).path).toBe("/moved");
	});
});

describe("saveBody", () => {
	const file = path.join(dir, "movie.mp4");

	it("replaces a longer file completely and reports progress", async () => {
		fs.writeFileSync(file, "0123456789");
		const progress = [];
		const res = new Response("abc", { headers: { "content-length": "3" } });
		expect(await saveBody(res, file, { onProgress: (p) => progress.push(p) })).toBe(3);
		expect(fs.readFileSync(file, "utf8")).toBe("abc");
		expect(progress.at(-1)).toBe(100);
	});

	it("stops at the size limit, announced or not", async () => {
		const announced = new Response("abcdef", { headers: { "content-length": "6" } });
		await expect(saveBody(announced, file, { maxBytes: 5 })).rejects.toThrow("too large");
		await expect(saveBody(new Response("abcdef"), file, { maxBytes: 5 })).rejects.toThrow("maximum size");
	});

	it("fails when the connection is cut before the end", async () => {
		const cut = net.createServer((s) =>
			s.once("data", () => {
				s.write("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nabc");
				setTimeout(() => s.destroy(), 20);
			}),
		);
		await new Promise((ok) => cut.listen(0, "127.0.0.1", ok));
		const res = await fetch(`http://127.0.0.1:${cut.address().port}/`);
		await expect(saveBody(res, file)).rejects.toThrow();
		cut.close();
	});
});
