import path from "node:path";
import crypto from "node:crypto";
import { Elysia, ElysiaCustomStatusResponse, file } from "elysia";
import { cookie } from "@elysiajs/cookie";
import { jwt } from "@elysiajs/jwt";
import { openapi } from "@elysiajs/openapi";
import staticPlugin from "@elysiajs/static";
import { getSetting, setSetting } from "./db";
import { generalLogger as logger } from "./logger";
import { CLIENT_DIR } from "./config";
import { prepareSetup } from "./setup";
import { describeTrustedProxies } from "./clientIp.js";
import { applyLegacyTrustProxy } from "./utils.js";

import { AuthPlugin } from "./plugins/auth.plugin";
import { ProtectorPlugin } from "./plugins/protector.plugin";
import { rateLimitHandler } from "./plugins/rate-limit.plugin";

import { HealthRoute } from "./routes/health.route";
import { AuthRoutes } from "./routes/auth.route";
import { MissingRoutes } from "./routes/missing.route";
import { SettingsRoutes } from "./routes/settings.route";
import { SystemRoutes } from "./routes/system.route";
import { DownloadsRoutes } from "./routes/downloads.route";
import { TelegramRoutes } from "./routes/telegram.route";
import { IARoutes } from "./routes/ia.route";
import { OpendirRoutes } from "./routes/opendir.route";
import { HTTPImportRoutes } from "./routes/httpimport.route";

let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
	JWT_SECRET = getSetting("jwtSecret");
	if (!JWT_SECRET) {
		JWT_SECRET = crypto.randomBytes(32).toString("hex");
		setSetting("jwtSecret", JWT_SECRET);
	}
}

export const app = new Elysia()
	.onError(({ code, error, set }) => {
		// A status a hook threw on purpose (e.g. ProtectorPlugin's 401): let
		// Elysia send it as-is instead of turning it into a 500.
		if (error instanceof ElysiaCustomStatusResponse) return;
		if (code === "VALIDATION") {
			process.env.NODE_ENV === "development" && logger.error(error);
			set.status = 400;
			return { success: false, message: "Bad request" };
		}
		if (code === "NOT_FOUND") {
			set.status = 404;
			return { success: false, message: "Not Found" };
		}

		set.status = 500;
		logger.error(`[SERVER] 💥[${code}] Server Error: `, error);
		const message =
			process.env.NODE_ENV === "development"
				? error.message
				: "Internal Server Error";
		return { success: false, message };
	})

	.use(cookie())

	.use(
		jwt({
			name: "jwt",
			secret: JWT_SECRET,
		}),
	)

	.use(HealthRoute)

	.guard((authApi) =>
		authApi
			.onBeforeHandle(rateLimitHandler({ limit: 10, windowMs: 60000 }))
			.use(AuthPlugin)
			.use(AuthRoutes),
	)

	.guard((protectedApi) =>
		protectedApi
			.use(AuthPlugin)
			.use(ProtectorPlugin)
			.use(MissingRoutes)
			.use(SettingsRoutes)
			.use(SystemRoutes)
			.use(DownloadsRoutes)
			.use(TelegramRoutes)
			.use(IARoutes)
			.use(OpendirRoutes)
			.use(HTTPImportRoutes),
	)

	.use(
		staticPlugin({
			assets: CLIENT_DIR,
			prefix: "/",
			indexHTML: true,
			alwaysStatic: true,
			maxAge: 7 * 24 * 60 * 60,
		}),
	)

	.get("/", () => file(path.join(CLIENT_DIR, "index.html")), {
		detail: {
			hide: true,
		},
	});

if (process.env.NODE_ENV === "development") {
	app.use(
		openapi({
			exclude: {
				paths: ["/", "/*", ""],
			},
			documentation: {
				info: {
					title: "eziarr API 🍿",
					version: "1.0.0",
					description:
						"The ultimate backend for managing missing *Arr media, scraping Telegram, and deep-searching the high seas.",
					contact: {
						name: "c4lyp5o",
						url: "https://github.com/c4lyp5o/eziarr",
						email: "calypso[at]calypsocloud.one",
					},
					license: {
						name: "MIT",
						url: "https://opensource.org/licenses/MIT",
					},
				},
				servers: [
					{
						url: "http://localhost:5000",
						description: "Local Development Server",
					},
				],
				tags: [
					{ name: "Auth", description: "Authentication and authorization" },
					{ name: "General", description: "System health and sync" },
					{
						name: "*Arr Integration",
						description: "Commands for Radarr, Sonarr, Lidarr",
					},
					{
						name: "Telegram",
						description: "MTProto auth and channel scraping",
					},
					{
						name: "Alternative Sources",
						description: "Internet Archive & Open Directories",
					},
					{
						name: "Settings",
						description: "Database and worker configuration",
					},
				],
			},
		}),
	);
}

// First boot: an env password completes setup, otherwise this prints the
// one-time setup code on stdout (see setup.js); then start listening.
// No top-level await here: PM2 loads this file with require(), and Bun
// refuses to require() a module whose top-level await really suspends
// (hashing EZIARR_PASSWORD does), which crash-looped the server.
prepareSetup()
	.then(() => {
		const legacyWarning = applyLegacyTrustProxy();
		if (legacyWarning) logger.warn(`[SERVER] ${legacyWarning}`);
		logger.info(`[SERVER] ${describeTrustedProxies()}`);
		app.listen(process.env.PORT || 5000);
		process.env.NODE_ENV === "development" &&
			logger.info("[SERVER] 📘 eziarr OpenAPI UI enabled at /openapi");
		logger.info(
			`[SERVER] eziarr is running at ${app.server?.hostname}:${app.server?.port}`,
		);
	})
	.catch((err) => {
		logger.error("[SERVER] Failed to start server: ", err);
		process.exit(1);
	});
