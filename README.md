# 3speak-banners

Auto-updating creator banners for 3Speak: one transparent pill-shaped PNG per
creator, served at `https://3speak.tv/banners/<account>.png`.

![Example banner for @tibfox](docs/example-banner-tibfox.png)

Each banner shows the avatar, `@account`, the profile bio (cut at 100
characters), the last upload date, followers, reputation, video and shorts
counts, and the 3Speak logo. Long-form video posts made on 3Speak end with the
creator's banner, linked to their channel (see `new-3speak-tv`,
`src/context/EmbedUploadContext.jsx`).

## How it works

- **Enrolment.** Every account with a published upload since
  `BANNER_ENROLL_SINCE` gets a banner, plus `BANNER_EXTRA_USERS`. Enrolment is
  permanent.
- **Refresh loop** (every `BANNER_POLL_MS`, default 5 min). For each enrolled
  account it reads upload counts from the 3Speak Mongo (read-only) and the
  profile from Hive, and redraws the PNG only when something on it changed.
  Bump `DESIGN_VERSION` in `lib/render.js` after any visual change, so every
  banner is redrawn on the next cycle.
- **On demand.** A request for a banner that does not exist yet, from an
  account with any upload since `BANNER_ENROLL_SINCE`, is drawn inside the
  request (about 1-2 s). A freshly published post therefore never shows a 404
  that Hive's image proxies would cache. Other names get a 404.
- **Banned** creators (`contentcreators.banned`) get no banner; an existing one
  is removed.

The video and shorts counts copy the queries of the checker's
`/user/:username/counts` (`3speakchecks/routes/user.js`), so the banner matches
the profile tabs. Change both together.

## Layout

| Path | What |
|---|---|
| `server.js` | HTTP: `GET /<account>.png` (also `/@<account>.png`), `GET /health` |
| `lib/worker.js` | enrolment, refresh loop, on-demand rendering |
| `lib/stats.js` | Mongo reads (counts, last upload, banned) |
| `lib/hive.js` | followers, reputation, bio, avatar URL (batched JSON-RPC) |
| `lib/render.js` | the design: SVG rendered to PNG with resvg |
| `lib/store.js` | `data/banners/<account>.png` + `data/state.json`, atomic writes |
| `render-cli.js` | `node render-cli.js <account>` redraws one banner now |
| `fonts/` | Roboto (Apache License 2.0, see `fonts/LICENSE.txt`) |
| `deploy/` | systemd unit and nginx location as used in production |

## Setup

Needs Node 22 and `ffmpeg` on the PATH (it crops avatars to a square).

```bash
npm install
cp .env.example .env   # set MONGODB_URI (read-only use)
chmod 600 .env
```

Everything else is set in the systemd unit (`deploy/prod-3speak-banners.service`):
`PORT` (4046), `HOST` (127.0.0.1), `BANNER_ENROLL_SINCE`, `BANNER_EXTRA_USERS`,
`BANNER_POLL_MS`. Optional: `BANNER_SCALE` (default 1.5, giving 1980x360),
`BANNER_DATA_DIR`, `HIVE_RPC_ENDPOINTS`.

```bash
cp deploy/prod-3speak-banners.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now prod-3speak-banners
```

Then add `deploy/nginx-banners.conf` to the site's vhost and reload nginx.

## Caching

The service sends `Cache-Control: public, max-age=600` with an ETag. Hive
frontends show post images through their own proxies, which keep their own
copy (images.hive.blog and PeakD's wsrv.nl for up to a year, Ecency about a
day), so a banner inside a post can lag the live PNG. The direct
`3speak.tv/banners/` URL is always current.
