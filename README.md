# eziarr

**Find and grab what Radarr, Sonarr and Lidarr are still missing.**

eziarr sits beside your *Arr stack. It lists every missing movie, episode and album in one place, keeps asking your indexers for them, and when the indexers come up empty it searches the places they don't look (Telegram channels, the Internet Archive and open directories), downloads what you pick, and hands the file to the right *Arr to import.

![The eziarr poster wall: every missing title, with live download state](assets/dashboard.png)

## ✨ Features

- **One wall for everything missing.** Radarr, Sonarr and Lidarr in a single poster wall, filtered by movies, episodes, albums or what's on its way, sorted by release date or title, with a search box (`/`) and a light/dark theme. It stays fast with thousands of titles.
- **A series is one card.** When several episodes of a show are missing, they fold into one card: search them all at once, or open the episode list.
- **"Not out yet" kept apart.** Titles that haven't been released (or have no date) get their own filter, so "missing" means something a search can find.
- **Act on many at once.** Select titles and search for, or stop monitoring, all of them in one go.
- **Live download state on every title.** Each poster shows whether it's downloading (with real progress), queued or stalled, updated as it happens. When a download finishes you get a toast, and, if you turn them on, a system notification while eziarr is in the background.
- **Install it as an app** on your phone or desktop (over HTTPS).
- **Hunter.** A background worker re-searches old missing items on your indexers on a schedule.
- **Deep search** when the indexers fail:
  - **Indexers** via Prowlarr, with a **force grab** that temporarily lifts quality-profile, language and queue restrictions to push a release through. Each release shows what its name says (resolution, source, codec, HDR, audio), its peers, grabs and age, and warnings for camera rips, dead torrents and files too small to be real; the same release on several indexers is one row.
  - **Telegram** (your own account over MTProto, so large files work). One search covers every channel you've joined, and each result says which channel it's from. The search box is editable, and eziarr also tries the other ways a name gets written ("5 cm" and "5cm", "Part 2" and "Part II") and the alternate titles your *Arr knows, then ranks files by how well they match.
  - **Internet Archive** and **open directories** (Apache/Nginx listings).
- **Auto-import.** Downloads are renamed the way the *Arr expects ("Title (Year).ext", "Series S01E02.ext") and imported with a targeted scan. For movies, eziarr checks with Radarr that the file really landed before calling it done.
- **Keeps running when an *Arr doesn't.** If one *Arr is down, the rest of the wall still loads and the UI says which service isn't answering.

| | |
| --- | --- |
| ![Deep search: indexers](assets/results.png) | ![Deep search: Telegram](assets/telegram.png) |
| ![Settings](assets/settings.png) | ![Download queue](assets/queues.png) |

<details>
<summary>More screenshots</summary>

| | |
| --- | --- |
| ![Light theme](assets/dashboard-light.png) | ![Internet Archive](assets/ia.png) |
| ![Open directory](assets/opendir.png) | ![Download history](assets/history.png) |
| ![Download stats](assets/stats.png) | ![Logs](assets/logs.png) |
| ![Sign in](assets/login.png) | ![First-start setup](assets/firsttime.png) |

<img src="assets/dashboard-mobile.png" alt="On a phone" width="320">

</details>

## 🚀 Getting started

### Docker (recommended)

1. Copy the example compose file:

   ```bash
   cp compose.example.yml compose.yml
   ```

2. In `compose.yml`, set the downloads path to a folder your *Arrs can read.

The container runs as uid 1000 (the `bun` user), so the mounted folders must be writable by it. Upgrading from 1.6 or earlier (uid 100, separate `db`/`logs` volumes): see **Upgrading** under 1.7.0 in [CHANGELOG.md](CHANGELOG.md). It has a built-in health check on `/api/v1`.

Then:

1. `docker compose up -d` and read the setup code from the log: `docker compose logs eziarr`.

   ```
   ┌───────────────────────────────────────────────┐
   │ First start: set the eziarr password          │
   │ setup code  ZF38-JKBJ                         │
   └───────────────────────────────────────────────┘
   ```

2. Open `http://<your-server>:5000`, enter the code and choose a password (8+ characters).
3. In **Configuration**, add Radarr, Sonarr and/or Lidarr (URL + API key; **Test** checks each one), and optionally Prowlarr and Telegram.

eziarr then syncs your missing lists and starts hunting.

To skip the setup code, set `EZIARR_PASSWORD` (or `EZIARR_PASSWORD_FILE`) before the first start.


### Run behind a reverse proxy

eziarr works behind any reverse proxy (Traefik, Caddy, nginx, a cloud load balancer) or none. Point the proxy at port 5000 of the container.

- **HTTPS**: the sign-in cookie turns `Secure` when the proxy sends `X-Forwarded-Proto: https`. Set `COOKIE_SECURE=true` or `false` to override.
- **Client IP**: nothing to set for a proxy on the same Docker network or LAN. eziarr reads `X-Forwarded-For` from private and loopback peers (`TRUSTED_PROXIES=private`, the default). For a proxy elsewhere, set `TRUSTED_PROXIES` to its address or subnet; `none` turns forwarding headers off.
- **Close the port**: with a proxy in front, don't publish port 5000 to the network. Remove `ports:` or bind it to `127.0.0.1`. Otherwise someone can reach eziarr around the proxy and choose their own IP.

### From source

Requires [Bun](https://bun.sh) 1.4.

```bash
bun run install           # installs backend and frontend
bun run build:client      # builds the UI into client/
bun start                 # runs the server and worker under PM2
```

For development, see [DEVELOPER.md](DEVELOPER.md#contributing).

## ⚙️ Configuration

### Path mapping (Docker vs. your *Arrs)

eziarr downloads into `/app/downloads` inside its container and then asks the *Arr to import that path. If the *Arr runs elsewhere (on the host, another container or a Windows box), it sees that folder under a different path, and the import finds nothing.

Mount a folder both can reach to `/app/downloads`, then set **Configuration → Path Translation → *Arr Remote Path** to where the *Arr sees that same folder, for example `D:\eziarr` or `/data/eziarr`. eziarr rewrites the path (including slashes for Windows) before asking for the import.

### Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `EZIARR_PASSWORD` / `EZIARR_PASSWORD_FILE` | unset | Sets the password on first start and skips the setup code. Ignored once a password exists. |
| `TRUSTED_PROXIES` | `private` | Peers whose `X-Forwarded-For` gives the client IP: addresses, CIDR blocks or `private`, comma-separated, or `none`. A malformed value stops the start. The old `TRUST_PROXY` still works for now (`1` or more = `private`, `0` = `none`). |
| `COOKIE_SECURE` | auto | Force `true`/`false` for the `Secure` cookie flag (auto: on when the request came in over HTTPS). |
| `JWT_SECRET` | generated | Session signing key; generated and stored on first start when unset. |
| `TZ` | `Asia/Kuala_Lumpur` | Time zone for logs and schedules. |
| `PORT` | `5000` | HTTP port. |
| `DATA_DIR` | `/data` | All state: `eziarr.sqlite` and `logs/` |
| `EZIARR_DB_DIR`, `EZIARR_LOG_DIR`, `EZIARR_DOWNLOAD_DIR` | `$DATA_DIR`, `$DATA_DIR/logs`, `/app/downloads` | Move the data directories (mainly for tests and non-Docker installs). |

Other settings (*Arr connections, Prowlarr, Telegram, sync and hunter intervals, path translation) live on the Configuration page.

### Limits and housekeeping

- A single download (HTTP or Telegram) is capped at **5 GiB**.
- Downloaded files that were never imported are swept after 24 hours; files a queued job still needs are kept.
- Logs rotate at 5 MB (three files kept): `general.log` (server), `worker.log` (worker) and `hunter.log`. The Logs tab shows the server and worker logs merged.
- Download history is kept indefinitely as an audit trail.

## 🔐 Security

- **Every page and API route requires a session**, except sign-in and first-start setup. A test walks the whole route table to keep it that way.
- **First start needs a one-time setup code** printed on the server console, so nobody who merely reaches a fresh install can claim it. It works once and changes on every restart until setup is done.
- **Sessions** are HttpOnly, `SameSite=Strict` cookies with a short-lived access token and a refresh token (1 day, or 30 with "keep me signed in"). Changing the password signs out every other browser and device.
- **Login is rate limited** to 10 attempts a minute per client. Behind a reverse proxy, clients are told apart by the address the proxy reports (`TRUSTED_PROXIES`, default `private`). `X-Forwarded-For` from any other peer is ignored, because any client can send it.
- **Download sources are SSRF-guarded:** URLs must be http(s), may not resolve to private, loopback, link-local, multicast or reserved addresses (including IPv4 hidden inside IPv6 forms), are re-checked at connect time, and redirects aren't followed.
- eziarr works over plain `http://` on a LAN. If you expose it to the internet, put it behind an HTTPS reverse proxy.

Found a security problem? Please report it privately; see [DEVELOPER.md](DEVELOPER.md#reporting-security-issues).

## ⬆️ Upgrading to 1.5

Nothing to change. The wall now follows a live event stream (`/api/v1/missing/stream`) instead of polling every 10 seconds. Traefik and Caddy pass it through as is; nginx honours the `X-Accel-Buffering: no` header eziarr sends. If a proxy holds the stream back anyway, the page notices and goes back to polling.

## ⬆️ Upgrading to 1.4

- **Behind a reverse proxy, set `TRUST_PROXY=1`.** Otherwise every client shares the proxy's login rate-limit bucket.
- **1.3 and earlier didn't enforce login on the API.** If your instance was reachable by people you don't trust, change the password after upgrading and check that the *Arr URLs in Settings are still yours.
- The worker now writes `worker.log` next to `general.log`.

The full list is in the [CHANGELOG](CHANGELOG.md).

## License

[MIT](LICENSE)

## Development

Setup, commands, tests, linting and the `development` → `master` release flow are in [DEVELOPER.md](DEVELOPER.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).
