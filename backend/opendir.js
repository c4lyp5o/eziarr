import { URL } from "node:url";
import { assertOk } from "./http.js";
import { isSafeUrl, safeFetch } from "./utils";
import { generalLogger as logger } from "./logger";

const VIDEO_EXTENSIONS = new Set([
	".mkv",
	".mp4",
	".avi",
	".mov",
	".wmv",
	".flv",
	".webm",
	".m4v",
]);

export const scanOpenDir = async (dirUrl) => {
	if (!(await isSafeUrl(dirUrl)))
		throw new Error("Invalid or unsafe URL provided.");

	logger.info(`[OPENDIR] Scanning ${dirUrl}`);

	const res = await safeFetch(dirUrl, { signal: AbortSignal.timeout(30000) });
	assertOk(res);

	const html = await res.text();

	const linkRegex = /<a\s+(?:[^>]*?\s+)?href="([^"]*)"/gi;
	const files = [];

	let match;
	// biome-ignore lint/suspicious/noAssignInExpressions: i had to
	while ((match = linkRegex.exec(html)) !== null) {
		const rawLink = match[1];

		if (rawLink === "../" || rawLink === "./" || rawLink.includes("?"))
			continue;

		const absoluteUrl = new URL(rawLink, dirUrl).href;

		const ext = absoluteUrl
			.substring(absoluteUrl.lastIndexOf("."))
			.toLowerCase();

		if (VIDEO_EXTENSIONS.has(ext)) {
			const filename = decodeURIComponent(
				rawLink.split("/").pop() || "Unknown",
			);

			files.push({
				filename: filename,
				downloadUrl: absoluteUrl,
				ext: ext,
			});
		}
	}

	return files;
};
