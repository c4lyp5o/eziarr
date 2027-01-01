import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";
import { http } from "../http.js";
import { app } from "../index.js";
import { setSetting } from "../db.js";
import { getAuthCookie } from "./testUtils.js";

vi.mock("../http.js", () => {
	return {
		http: {
			get: vi.fn(),
			post: vi.fn(),
			put: vi.fn(),
			delete: vi.fn(),
		},
	};
});

// The forcegrab body, with a Japanese original-language title (id 8) as a
// stand-in for any non-English film (Audition, Polong, etc.).
const forceGrab = (body) =>
	new Request("http://localhost/api/v1/missing/forcegrab", {
		method: "POST",
		headers: {
			Cookie: authCookieGlobal,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
	});

let authCookieGlobal = "";

describe("Force-grab language bypass", () => {
	beforeAll(async () => {
		authCookieGlobal = await getAuthCookie();
	});

	beforeEach(() => {
		vi.clearAllMocks();
		setSetting("radarrUrl", "http://fake-radarr:7878");
		setSetting("radarrApiKey", "fake_radarr_key");
		setSetting("sonarrUrl", "http://fake-sonarr:8989");
		setSetting("sonarrApiKey", "fake_sonarr_key");
	});

	it("Gate blocks a wrong-language release for an English title", async () => {
		// release/push -> rejected, release languages = [German], title original = English
		http.post.mockResolvedValueOnce({
			data: [
				{
					rejected: true,
					rejections: ["English is wanted, but found German"],
					languages: [{ id: 4, name: "German" }],
				},
			],
		});
		// movie originalLanguage = English (id 1)
		http.get.mockResolvedValueOnce({
			data: { originalLanguage: { id: 1, name: "English" } },
		});

		const res = await app.handle(
			forceGrab({
				service: "radarr",
				serviceId: 40,
				title: "Some English Movie 2026",
				downloadUrl: "https://fake-indexer.com/download.torrent",
			}),
		);
		const body = await res.json();

		expect(body.success).toBe(false);
		expect(body.message).toContain("Not grabbing");
		expect(body.message).toContain("forceLanguage");
		// must NOT have touched qualityprofile or the movie (no mutation)
		expect(http.put).not.toHaveBeenCalled();
		expect(http.delete).not.toHaveBeenCalled();
	});

	it("Gate allows a matching non-English release and swaps Radarr to an Any-language profile", async () => {
		// 1) release/push -> rejected for language, release languages = [Japanese]
		http.post.mockResolvedValueOnce({
			data: [
				{
					rejected: true,
					rejections: ["English is wanted, but found Japanese"],
					languages: [{ id: 8, name: "Japanese" }],
				},
			],
		});
		// 2) movie originalLanguage = Japanese -> gate allows
		http.get.mockResolvedValueOnce({
			data: { originalLanguage: { id: 8, name: "Japanese" } },
		});
		// 3) _ensureAnyLanguageProfile: GET qualityprofile -> none has language.id -1
		http.get.mockResolvedValueOnce({
			data: [
				{ id: 1, name: "Any", language: { id: 1, name: "English" } },
				{ id: 2, name: "SD", language: { id: 1, name: "English" } },
			],
		});
		// 4) POST create the Any-language profile -> returns id 99
		http.post.mockResolvedValueOnce({ data: { id: 99, name: "eziarr-any-language" } });
		// 5) GET the movie (item) to clone
		http.get.mockResolvedValueOnce({
			data: { id: 40, title: "Audition", qualityProfileId: 1, tags: [12] },
		});
		// 6) re-push -> accepted
		http.post.mockResolvedValueOnce({ data: [{ rejected: false }] });

		const res = await app.handle(
			forceGrab({
				service: "radarr",
				serviceId: 40,
				title: "Audition 1999",
				downloadUrl: "https://fake-indexer.com/download.torrent",
			}),
		);
		const body = await res.json();

		expect(body.success).toBe(true);
		expect(body.message).toContain("Bypassed");
		// The swap PUT: movie moved onto the temp Any-language profile (id 99).
		expect(http.put).toHaveBeenCalledWith(
			"http://fake-radarr:7878/api/v3/movie/40",
			expect.objectContaining({ qualityProfileId: 99 }),
			expect.anything(),
		);
		// The restore PUT: original movie payload (qualityProfileId 1 + tags back).
		// Audition has 2 tags, so the original payload differs from the swapped
		// payload — a single PUT could never satisfy both assertions, proving a
		// restore actually happened (not just the swap).
		expect(http.put).toHaveBeenCalledWith(
			"http://fake-radarr:7878/api/v3/movie/40",
			expect.objectContaining({ qualityProfileId: 1, tags: [12] }),
			expect.anything(),
		);
		expect(http.put).not.toHaveBeenCalledTimes(1); // swap + restore = 2
		// temp profile cleaned up
		expect(http.delete).toHaveBeenCalledWith(
			"http://fake-radarr:7878/api/v3/qualityprofile/99",
			expect.anything(),
		);
	});

	it("forceLanguage=true overrides the gate", async () => {
		// rejected for language, release = German, title original = English, but forced
		http.post.mockResolvedValueOnce({
			data: [
				{
					rejected: true,
					rejections: ["English is wanted, but found German"],
					languages: [{ id: 4, name: "German" }],
				},
			],
		});
		// gate: forceLanguage returns allowed before reading the movie
		// GET qualityprofile for the swap
		http.get.mockResolvedValueOnce({
			data: [
				{ id: 1, name: "Any", language: { id: 1, name: "English" } },
			],
		});
		http.post.mockResolvedValueOnce({ data: { id: 77, name: "eziarr-any-language" } });
		http.get.mockResolvedValueOnce({
			data: { id: 40, title: "Some English Movie", qualityProfileId: 1, tags: [] },
		});
		http.post.mockResolvedValueOnce({ data: [{ rejected: false }] });

		const res = await app.handle(
			forceGrab({
				service: "radarr",
				serviceId: 40,
				title: "Some English Movie 2026",
				downloadUrl: "https://fake-indexer.com/download.torrent",
				forceLanguage: true,
			}),
		);
		const body = await res.json();

		expect(body.success).toBe(true);
		expect(http.put).toHaveBeenCalled(); // did the swap despite mismatch
	});

	it("Sonarr: language mismatch fails honestly, no silent no-op", async () => {
		// release/push -> rejected for language, release = Japanese
		http.post.mockResolvedValueOnce({
			data: [
				{
					rejected: true,
					rejections: ["English is wanted, but found Japanese"],
					languages: [{ id: 8, name: "Japanese" }],
				},
			],
		});
		// episode -> series
		http.get.mockResolvedValueOnce({ data: { seriesId: 5 } });
		// series originalLanguage = English (mismatch)
		http.get.mockResolvedValueOnce({
			data: { originalLanguage: { id: 1, name: "English" } },
		});

		const res = await app.handle(
			forceGrab({
				service: "sonarr",
				serviceId: 123,
				title: "Some English Show S01E01",
				downloadUrl: "https://fake-indexer.com/download.torrent",
			}),
		);
		const body = await res.json();

		expect(body.success).toBe(false);
		expect(body.message).toContain("Not grabbing");
		expect(http.put).not.toHaveBeenCalled(); // never mutated the series
	});

	// The gate only runs for LANGUAGE rejections. A size-only rejection of a
	// release whose tagged language differs from the title's (common with
	// mislabelled rips) must still go through the normal profile relax.
	it("Size-only rejection is not blocked by the language gate", async () => {
		http.post.mockResolvedValueOnce({
			data: [
				{
					rejected: true,
					rejections: ["Size is too large"],
					languages: [{ id: 1, name: "English" }],
				},
			],
		});
		// The movie item: original language Malay. Had the gate run, it would
		// have read this and refused (English release vs Malay title).
		http.get.mockResolvedValueOnce({
			data: {
				id: 41,
				title: "Polong",
				qualityProfileId: 2,
				tags: [],
				originalLanguage: { id: 29, name: "Malay" },
			},
		});
		http.get.mockResolvedValueOnce({
			data: [
				{ id: 1, name: "Any" },
				{ id: 2, name: "HD" },
			],
		});
		http.post.mockResolvedValueOnce({ data: [{ rejected: false }] });

		const res = await app.handle(
			forceGrab({
				service: "radarr",
				serviceId: 41,
				title: "Polong 2026",
				downloadUrl: "https://fake-indexer.com/download.torrent",
			}),
		);
		const body = await res.json();

		expect(body.success).toBe(true);
		expect(http.put).toHaveBeenCalledWith(
			"http://fake-radarr:7878/api/v3/movie/41",
			expect.objectContaining({ qualityProfileId: 1 }),
			expect.anything(),
		);
	});

	// --- Temp profile handling (review follow-up) ---
	const RADARR = "http://fake-radarr:7878/api/v3";
	const languageRejection = () => ({
		data: [
			{
				rejected: true,
				rejections: ["English is wanted, but found Japanese"],
				languages: [{ id: 8, name: "Japanese" }],
			},
		],
	});
	// Route radarr calls by URL; release/push rejects first, then accepts.
	const radarr = ({ profiles, pushes = [languageRejection(), { data: [{ rejected: false }] }] }) => {
		const queue = [...pushes];
		http.get.mockImplementation(async (url) => {
			if (url === `${RADARR}/qualityprofile`) return { data: profiles };
			if (url.startsWith(`${RADARR}/movie/`))
				return {
					data: {
						id: Number(url.split("/").pop()),
						title: "Audition",
						qualityProfileId: 2,
						tags: [],
						originalLanguage: { id: 8, name: "Japanese" },
					},
				};
			throw new Error(`unrouted GET ${url}`);
		});
		http.post.mockImplementation(async (url, body) => {
			if (url === `${RADARR}/release/push`) return queue.shift() ?? { data: [{ rejected: false }] };
			if (url === `${RADARR}/qualityprofile`) return { data: { ...body, id: 99 } };
			throw new Error(`unrouted POST ${url}`);
		});
		http.put.mockResolvedValue({ data: {} });
		http.delete.mockResolvedValue({ data: {} });
	};
	const grab = (serviceId = 40) =>
		app.handle(
			forceGrab({
				service: "radarr",
				serviceId,
				title: "Audition 1999",
				downloadUrl: "https://fake-indexer.com/download.torrent",
			}),
		);

	it("Clones the 'Any' quality profile, not whichever profile is first", async () => {
		radarr({
			profiles: [
				{ id: 2, name: "HD-1080p", language: { id: 1, name: "English" }, items: ["1080p"] },
				{ id: 5, name: "Any", language: { id: 1, name: "English" }, items: ["every quality"] },
			],
		});
		const body = await (await grab()).json();

		expect(body.success).toBe(true);
		const created = http.post.mock.calls.find(([url]) => url === `${RADARR}/qualityprofile`);
		expect(created[1]).toMatchObject({ name: "eziarr-any-language", items: ["every quality"] });
	});

	it("Reuses a temp profile left by an earlier run and removes it afterwards", async () => {
		radarr({
			profiles: [
				{ id: 2, name: "HD-1080p", language: { id: 1, name: "English" } },
				{ id: 77, name: "eziarr-any-language", language: { id: -1, name: "Any" } },
			],
		});
		const body = await (await grab()).json();

		expect(body.success).toBe(true);
		expect(http.post.mock.calls.some(([url]) => url === `${RADARR}/qualityprofile`)).toBe(false);
		expect(http.delete).toHaveBeenCalledWith(`${RADARR}/qualityprofile/77`, expect.anything());
	});

	it("Runs two force-grabs on one *Arr one after the other", async () => {
		radarr({
			profiles: [{ id: 5, name: "Any", language: { id: 1, name: "English" } }],
			pushes: [languageRejection(), { data: [{ rejected: false }] }, languageRejection(), { data: [{ rejected: false }] }],
		});
		const events = [];
		const realPut = http.put.getMockImplementation();
		http.put.mockImplementation(async (url, body) => {
			events.push(`put ${url.split("/").pop()} profile ${body.qualityProfileId}`);
			return realPut ? realPut(url, body) : { data: {} };
		});
		http.delete.mockImplementation(async (url) => {
			events.push(`delete ${url.split("/").pop()}`);
			return { data: {} };
		});

		const [a, b] = await Promise.all([grab(40), grab(41)]);
		expect((await a.json()).success).toBe(true);
		expect((await b.json()).success).toBe(true);

		// Each grab swaps, restores and cleans up before the next one starts.
		// Which request reaches the handler first isn't fixed (body parsing
		// races), so either order is fine; interleaving is not.
		const run = (id) => [`put ${id} profile 99`, `put ${id} profile 2`, "delete 99"];
		expect([[...run(40), ...run(41)], [...run(41), ...run(40)]]).toContainEqual(events);
	});

	it("Pushes a usenet result as Usenet, and anything else as Torrent", async () => {
		http.post.mockResolvedValue({ data: [{ rejected: false }] });
		const push = async (extra) => {
			const res = await app.handle(
				forceGrab({
					service: "radarr",
					serviceId: 41,
					title: "Some.Movie.2026.1080p.BluRay",
					downloadUrl: "https://nzb.example/get/1",
					...extra,
				}),
			);
			expect((await res.json()).success).toBe(true);
			return http.post.mock.calls.at(-1)[1].protocol;
		};
		expect(await push({ protocol: "usenet" })).toBe("Usenet");
		expect(await push({ protocol: "torrent" })).toBe("Torrent");
		expect(await push({})).toBe("Torrent");
	});
});
