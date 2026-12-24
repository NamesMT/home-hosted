# Building a UI for home-hosted

The panel's UI is **a static site, and it is replaceable**. The stock one ships in the package;
yours is a folder of files the panel serves instead — same API, same authentication, no server
changes and no fork. Everything it can do is in [API.md](./API.md).

## Ask an AI to build it

This file plus [API.md](./API.md) is the whole contract, so a coding agent can do the work. Point it
at this repo and be specific:

> Help me build a UI for `home-hosted`: a nostalgic game theme. Servers as a party menu, health as
> HP bars, logs in a text-box pane, keyboard navigation, and a save-state corner for backups.
> Follow `docs/UI_CREATION.md` and `docs/API.md`.

Directions to borrow from live in [`mockups/`](./mockups).

## Install it

```text
$HHOSTED_HOME/.hh/.ui/        ← where your build lives
  index.html                  ← required, at the root
  assets/…
  ui.json                     ← optional, see below
```

**Global settings → Interface → Install UI** takes a `.zip` (refresh to see it); the zip may hold
the files at its root or inside one wrapper directory (`zip -r ui.zip dist` works). Copying by hand
into `.ui/` instead, put `index.html` at the root — `.ui/dist/index.html` is not served.

The upload is `multipart/form-data` with one `file` part, and it is **session-only**: a bearer
credential is refused `403 SESSION_REQUIRED`, because a UI is script on the panel's own origin. On
success the panel adds `uploadedAt` and `files` (the count unpacked) to the installed `ui.json`.

From the CLI, `home-hosted ui-switch` installs one from a GitHub release asset, a local zip
(`--file ./ui.zip`) or a URL. A release asset is checked against the sha256 digest GitHub publishes for
it.

**If it breaks:** `home-hosted ui-revert` (or *Revert to stock* in Global settings) brings the stock
UI back. The installed copy is deleted, not archived — keep your own copy of the build. While a
custom UI is active, `up` prints a reminder.

> [!IMPORTANT]
> **An installed UI hides the stock build**, so rebuilding the stock UI in this repo changes nothing
> until you revert. Run `home-hosted ui-revert` before testing stock, or use a fresh state with
> `pnpm dev --home /tmp/hh-dev`.
>
> | Path | What it is | Written by |
> | --- | --- | --- |
> | `uis/<name>/dist/` | the build the panel serves for that UI | `pnpm run build:ui` (stock only) |
> | `uis/dist/` | the release **zip** assets, not served | `pnpm run build:uis` |
> | `.hh/.ui/` | an **installed** UI, which wins | Install UI, `ui-switch`, a hand copy |

### Caching, and what a missing path means

| Path | `Cache-Control` |
| --- | --- |
| `/assets/<name>-<hash>.<ext>` with an 8-character base64url hash, as a Vite build emits | `public, max-age=31536000, immutable` |
| anything else, `index.html` included | `no-cache` |

So name every file that may change between builds with a content hash, or put it outside `/assets/`.

**A missing path is a 404 unless it can be a page.** An extension-less path (a client route such as
`/w/default/servers`), or any path outside `/assets/` requested with `Accept: text/html`, is answered
with `index.html`. A missing file fetched by a `<script>`, `<link>` or `fetch` is a 404, as is any
missing name under `/assets/`.

### `ui.json`

Every field is optional; together they let the panel show what is installed and offer updates:

```json
{ "name": "my-panel", "version": "2.1.0", "repo": "you/my-panel", "asset": "my-panel.zip" }
```

| field | |
| --- | --- |
| `name`, `version` | what Global settings → Interface shows |
| `repo` | `owner/name` the releases come from — all `ui-update` needs |
| `asset` | the release asset name, when a release carries more than one UI |

With `repo` set, `home-hosted ui-update` lists releases carrying your asset and installs the one you
pick (`--old` for older ones). Official UIs (`repo: NamesMT/home-hosted`) follow the panel's own
version instead. Don't write `tag` or `unix` — this repo's build stamps those.

## Rules of the road

1. **Static only.** Everything comes from the API.
2. **Same origin, relative paths.** Call `/api/...`, never an absolute host — the panel may be reached
   over loopback, a LAN IP, TLS or a proxy. Deep links fall back to `index.html` (see
   [Caching, and what a missing path means](#caching-and-what-a-missing-path-means)).
3. **Keep the login flow.** `401 { code: "AUTH_REQUIRED" }` → show a login screen and
   `POST /api/auth/login` with `{ id, secret }`. While `session.usingDefaultPassword` is true, tell the
   person to change the first-run secret (`home-hosted status` on the machine shows it).
4. **Live data from SSE** (`/api/events`). A panel that only polls feels broken.
5. **Self-host your assets.** An offline home server should not need a CDN.
6. **Plain-http LAN friendly.** No `Secure`-only cookies, no hard-coded port, and no reliance on
   secure-context APIs: `navigator.clipboard` is *undefined* on `http://192.168.x.x`. Fall back to
   `document.execCommand('copy')` and say so when even that fails.
7. **A phone is a real client.** Controls ≥ 24 px, ≥ 44 px under `@media (pointer: coarse)`; rows
   fit the width or visibly scroll; check 320 px, not only 390 px; keyboard hints only under
   `@media (hover: hover)`.
8. **Give each page its own path.** Matching the stock paths keeps two UIs of one panel alike:
   `/w/<workspace>` (· `/servers` · `/logs` · `/settings`), `/w/<workspace>/servers/<id>`,
   `/global/overview`, `/global/settings`, `/proxy`.
9. **Zip limits:** ≤ 128 MB to upload, ≤ 20 000 entries and ≤ 512 MB uncompressed; no absolute paths, `..`, symlinks or
   drive letters.

## What a UI has to get right

- **Key servers by `(workspaceId, serverId)`.** The same id can exist in two workspaces, and every
  `server` and `log` frame carries both.
- **Send an entry as a diff.** `POST /api/servers` and `PATCH` take only what the person chose; the
  workspace's server defaults fill the rest.
- **A live frame must never overwrite a half-typed edit.** State frames arrive every second. Refill
  a settings block only while it is untouched since it was last filled, and track *every* field the
  block holds, lists included.
- **Decide to open the stream from the session**, not from the auth flags: with auth off both flags
  stay `false`, and a watcher on them never fires.
- **Reconnect after the browser gives up.** Sessions live in memory, so a restarted panel answers the
  stream's reconnect with `401`, and an `EventSource` stops retrying on any non-`200`. On an error
  with `readyState === CLOSED`, re-check the session: signed out goes to login, anything else
  reconnects with backoff.
- **Resume a stream, don't rebuild it** ([how](./API.md#resuming-a-stream)): treat the replay as log
  lines only, never as fresher state. A fresh per-server stream seeds its last 200 lines, so clear
  that server's buffer on a fresh `open` — but not on a resumed one, or the replay lands in a buffer
  you just emptied.
- **Tolerate a value you have not heard of.** A newer panel may add a status or a health state; show
  it as it came rather than refusing the frame.
- **Text the panel formats itself** (a backup entry's label, why a path is skipped) arrives as
  English plus an optional `labelKey`/`noteKey` and `…Params`. Resolve the key if you have a catalog,
  otherwise render the English.
- **An event's `actor`** (`policy`, `user`, `agent`, `boot`) says what asked for it. It is absent on
  older events and on a `start`/`exit` nobody asked for (a process that ended on its own).
- **Render a timestamp as ISO in the host's timezone**, never localised: `YYYY-MM-DD` /
  `YYYY-MM-DD HH:MM:SS`, and `HH:MM:SS.mmm` for a log line. A date is read against log lines and
  pasted into bug reports, so it must sort and match as a string. Relative times (`12s ago`) may use
  `Intl`.
- `GET /api/backups` is not in the state frame: fetch it when a dialog opens.

## Building one in this repo

The repo's own UIs are Vite + Vue apps: `uis/<name>/` holds `index.html`, `src/`, a `tsconfig.json`
and a `vite.config.ts` calling `createUiConfig` from `uis/vite.shared.ts`, with `public/ui.json`
naming it. Start from stock's `tsconfig.json`: its `#src/shared/lazy` path is what lets the build
precompile the schemas. Yours does not have to be Vite — only the output matters.

```sh
pnpm dev --ui <name>                      # panel on :6600, your UI's dev server on :6601, /api proxied
node scripts/build-uis.mjs <name> --zip   # → uis/dist/home-hosted-ui-<name>.zip
```

Inside the repo, `@shared/…` is `src/shared/` and `@server` gives types only. Reuse what is there
rather than re-implementing the rules above: `@shared/api-client` (the API client),
`@shared/live-store` (stream, reconnect and resume), `@shared/patch-diff` (`diffFields`),
`@shared/ui-format` (`formatDateIso`, `formatDateTimeIso`, `formatClockIso`), `@shared/live-frames`
(unknown values), and `uis/tap-targets.css`. A Vue UI also has `@ui-shared/…` (`uis/shared/`), the
composables both UIs here use: `useUnsavedGuard`, `useJobRuns`, `useLogFiles` and others. All of it is
optional: it is compiled into your build, and the panel knows nothing about it.

## A worked example, outside this repo

```bash
npm create vite@latest my-panel -- --template vue-ts
cd my-panel && pnpm install && pnpm run build      # → dist/
cd dist && zip -r ../my-panel.zip . && cd ..
# Global settings → Interface → Install UI, then refresh
```

For development, proxy `/api` from your dev server to a panel (`pnpm dev` in this repo runs one on
`http://127.0.0.1:6600`, account `default` with secret `dev`). Two settings matter:

- **`changeOrigin: false`.** The panel answers `421 HOST_NOT_ALLOWED` to a `Host` it does not know,
  and a proxy that rewrites it sends one the panel never accepted.
- **Proxy `/healthz` and `/openapi` too**, not only `/api`, or the dev server answers `index.html`
  for them. `uis/vite.shared.ts` is a working configuration.

## Checklist

- [ ] `index.html` at the root of the zip (or of `.ui/` when you copy by hand), assets
      **root-absolute** (`/assets/…`, never `./assets/…`, which breaks on a deep link)
- [ ] `ui.json` with a name and version (plus `repo`/`asset` to follow your releases)
- [ ] every [rule of the road](#rules-of-the-road) holds: open a deep link, sign out, and try it on a phone
      over plain http
