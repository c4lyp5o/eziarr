import { MAX_DOWNLOAD_BYTES } from "./config";
import { assertOk } from "./http.js";
import { isSafeUrl, prepareFileDownload, safeFetch } from "./utils";
import { generalLogger as logger } from "./logger";

const HEADER_TIMEOUT_MS = 30000;

/** Write a response to a file. Throws when it is too large or cut off. */
export const saveBody = async (
	response,
	outputPath,
	{ onProgress, maxBytes = MAX_DOWNLOAD_BYTES } = {},
) => {
	const totalLength = Number(response.headers.get("content-length")) || 0;
	if (totalLength > maxBytes) {
		await response.body?.cancel();
		throw new Error(
			`Remote file is too large (${totalLength} bytes > ${maxBytes} bytes)`,
		);
	}

	// Bun's writer keeps what an existing file has past the new end: empty it.
	await Bun.write(outputPath, "");
	const writer = Bun.file(outputPath).writer();
	let downloadBytes = 0;
	try {
		for await (const chunk of response.body ?? []) {
			downloadBytes += chunk.length;
			if (downloadBytes > maxBytes)
				throw new Error(`Download exceeded maximum size (${maxBytes} bytes)`);
			writer.write(chunk);
			await writer.flush();
			if (onProgress && totalLength)
				onProgress(Math.round((downloadBytes / totalLength) * 100));
		}
	} finally {
		await writer.end();
	}
	return downloadBytes;
};

export const downloadHttpFile = async (url, filename, onProgress) => {
	if (!(await isSafeUrl(url)))
		throw new Error("Invalid or unsafe URL provided.");

	const { outputDir, outputPath } = await prepareFileDownload(filename);

	logger.info(`[DOWNLOADER] 📥 Starting Download: ${url}`);

	// The limit is for the answer to start: a large file may take hours.
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(new Error(`timeout of ${HEADER_TIMEOUT_MS}ms exceeded`)),
		HEADER_TIMEOUT_MS,
	);
	let response;
	try {
		response = await safeFetch(url, { signal: controller.signal });
	} finally {
		clearTimeout(timer);
	}
	assertOk(response);

	const downloadBytes = await saveBody(response, outputPath, { onProgress });
	logger.info(`[DOWNLOADER] ✅ Download Complete: ${outputPath}`);
	return {
		success: true,
		path: outputDir,
		filePath: outputPath,
		downloadBytes,
	};
};
