# Reverse proxy

Publishes servers under hostnames with automatic HTTPS: `git.example.com` → your Gitea entry, `media.example.com` →
Jellyfin. The engine is **Caddy**; the panel downloads it, runs it and writes its configuration from your routes.

Set it up in **Others → Reverse Proxy**, or with [`home-hosted proxy`](./CLI.md#reverse-proxy).

## Quick start

1. **Install the engine**: one button.
2. **Set the [ports](#ports)** and the ACME e-mail.
3. **Add a route**: a hostname and a target. **It is open to everyone** unless you set
   [who may open it](#who-may-open-an-app).
4. Point the hostname's DNS at this machine ([Dynamic DNS](./DDNS.md) can do that) and switch the proxy on.

The panel saves this in `$HHOSTED_HOME/.hh/settings.json`:

```json
{
  "proxy": {
    "enabled": true,
    "engine": "caddy",
    "httpPort": 80,
    "httpsPort": 443,
    "email": "me@example.com",
    "staging": false,
    "routes": [
      { "id": "gitea", "host": "git.example.com", "target": "server", "workspace": "default", "server": "gitea" },
      { "id": "panel", "host": "panel.example.com", "target": "panel" },
      { "id": "nas", "host": "nas.example.com", "target": "external", "url": "http://10.0.0.5:8080", "tls": "off" }
    ]
  }
}
```

## Ports

A public certificate needs the internet to reach ports `80` and `443` (or use [DNS-01](#dns-01)). Pick one:

- **4480 and 4443** (`httpPort`, `httpsPort`, or one click in the page), with `80 → 4480` and `443 → 4443` forwarded on your
  router. Needs no privilege.
- **80 and 443** directly. On Linux, allow it, **again after every engine install or update**:

  ```sh
  sudo setcap 'cap_net_bind_service=+ep' "$HHOSTED_HOME/.hh/.proxy/bin/hh-caddy"
  ```

A port held by something else is refused; the panel never kills a listener it did not start. A holder with `setcap` is
reported without a pid.

## Routes

| Field | Notes |
| --- | --- |
| `id` | Stable name, `[a-z0-9_-]`. |
| `host` | The hostname. A local-only name (`gitea.lan`, `box`, an IP) gets a certificate from the engine's own CA. |
| `enabled` | A disabled route stays configured but is not served. |
| `target` | `server` (a supervised entry), `panel` (this control panel), `external` (any `host:port`). |
| `workspace` + `server` | For `target: "server"`. While the server is stopped, visitors get the page for a hostname no route claims, unless it has [`onDemand`](#apps-that-sleep). |
| `url` | For `target: "external"`, e.g. `http://10.0.0.5:8080`. A path, query or credentials is refused. An `https://` upstream's certificate is verified. |
| `path` | Optional prefix, so one hostname serves several apps. Case and slashes do not matter (`app`, `/App/`). The longest match wins; a route without one takes the rest. |
| `tls` | `auto` (default), `off`, `manual`: see [HTTPS](#https). |
| `upstreamSkipVerify` | Off by default. On, an `https://` upstream's certificate is not verified, so an impostor is accepted too. |
| `access` | [Who may open it](#who-may-open-an-app). Absent: everyone. |
| `dnsAccount` | `workspace/account` for a [DNS-01](#dns-01) challenge. |

- **A route that cannot be served** (its server was removed, no valid certificate pair) is left out, and its row says why.
  The others keep serving. A save that adds or changes such a route is refused while the proxy is on.
- **A route to the panel exposes the panel.** It needs authentication on and your own secret, not the first-run one
  ([SECURITY.md](./SECURITY.md)), or the save is refused. An `external` route to the panel's own port counts too.

## Who may open an app

Without `access`, a route is open to everyone who can reach the hostname. Set it in the route's form, or:

```bash
home-hosted proxy edit jellyfin --sign-in                        # ask for a panel account
home-hosted proxy edit jellyfin --networks 192.168.1.0/24        # and let the home network in without one
home-hosted proxy edit jellyfin --open                           # everyone again
```

```json
{ "id": "jellyfin", "host": "media.example.com", "target": "server", "workspace": "default", "server": "jellyfin", "access": { "signIn": true, "networks": ["192.168.1.0/24"] } }
```

- **`signIn`** shows a sign-in page on the app's hostname. The account needs the **`apps`** scope (`admin` includes it), and
  its workspace and server limits apply. For someone who should open one app and nothing in the panel:
  `home-hosted account create sam --scope apps --servers jellyfin`. An account with a limit opens no `external` route.
- **`networks`** lets addresses and ranges in with no sign-in. Without `signIn`, everyone else is refused. Do not list a CDN's
  or tunnel's address: every visitor has it.
- **Only the proxy is guarded.** Leave the app bound to `local`, or its own port stays open to your network.
- **A program cannot sign in** (a phone app, a Git client, a webhook). List its network, or give the path it uses, such as
  `/api`, a route of its own without `access`.
- **While the panel is down, a route with `signIn` answers `502`.** Open routes and `networks` keep working.
- A sign-in lasts 7 days for that hostname. Any change to the account ends it, and so does `/.home-hosted/sign-out` on that
  hostname. An open WebSocket stays until it closes.
- [Two-step sign-in](./SECURITY.md#accounts-sessions-and-lockout) applies, but is set up in the panel, so an account with only
  `apps` cannot.
- With `tls: "off"` the secret crosses the network unencrypted.
- A route to the panel takes `networks` only; the panel has its own sign-in.

## Apps that sleep

A server with [`onDemand`](./SERVERS.md#starting-on-the-first-visit) starts on the first visit to its route, which reads
"asleep" until then. Visits are counted from logs under `.hh/.proxy/state/visits/` that hold times and status codes, not
addresses or pages.

While any route leads to such a server, connections that a configuration change would cut get 5 minutes to end. That includes
those of a route you just closed off.

## HTTPS

| `tls` | What it means |
| --- | --- |
| `auto` | A public name gets a Let's Encrypt certificate, renewed in the background. A local-only name gets one from the engine's own CA. |
| `off` | Plain HTTP on the http port. |
| `manual` | One of the [uploaded pairs](#uploaded-certificates), whichever covers the hostname. |

- **`email`** is required for a public hostname. **`staging`** uses Let's Encrypt's test CA: untrusted certificates, no rate
  limit. ZeroSSL is not offered.
- A certificate that nears its end unrenewed [sends a notification](./NOTIFICATIONS.md#panel-wide-alerts).

| The table shows | Meaning |
| --- | --- |
| *issued*, *uploaded* | it has its certificate |
| *pending* | no certificate yet. The name is served with an untrusted one. **Check that 80 and 443 reach the engine's ports** |
| *failed* | the engine's reason is shown |
| **Fell back to Local CA** | the CA refused. The name is served with an untrusted certificate; the next try is about **8 hours** later |
| *local* | a local-only name, signed by the engine's own CA |

- **Force retry certificate**, on a fell-back row, asks again at once. The hostname is briefly not served. It is refused when
  it is the only one served.
- A removed route's certificate is dropped; a disabled route keeps its own.
- A hostname **no route claims** gets a page saying so.

### The engine's root certificate

When you serve a **local-only name** with `tls: "auto"`, the engine adds its CA's root to this machine's trust store (the
system's, and Firefox's and Java's), so that browsers here accept it. Other devices need the root installed by hand. Without
such a route nothing is added.

- On Linux it needs `sudo`. If the engine cannot, it logs the failure and serves the name with an untrusted certificate.
- Each home-hosted home on a machine installs its own root.
- **It is never removed for you**, not even when you delete `.hh`. Releases before 0.28 added it for any HTTPS route. Remove
  it before you delete `.hh`:

  ```bash
  cd "${HHOSTED_HOME:-$HOME/.home-hosted}/.hh/.proxy"
  ./bin/hh-caddy untrust --cert engine/data/pki/authorities/local/root.crt
  ```

  While a local-only route is served, the engine adds it again.

## Uploaded certificates

Add a PEM pair per name under **Uploaded certificates**, and set the route's TLS to *Uploaded certificate* (`tls: "manual"`).
The engine uses the pair that covers the hostname.

- The panel shows each pair's subject, issuer, expiry and hostnames, and marks unused ones.
- A pair that is expired, not yet valid, or whose key does not match is never served, and a route that needs it is refused.
- A pair cannot be removed while a route serves it.
- After editing a pair on disk, press **Apply**.

## DNS-01

DNS-01 gets a certificate with **no inbound port**: behind CGNAT, a router you cannot forward, or a VPN-only host. Turn it on
in the page and give routes a DNS account:

```json
{
  "proxy": {
    "dns01": { "enabled": true, "resolvers": [] },
    "routes": [
      { "id": "gitea", "host": "git.example.com", "target": "server", "workspace": "default", "server": "gitea", "dnsAccount": "default/cf" }
    ]
  }
}
```

- **The account** is one from **Workspace Settings → Dynamic DNS** ([DDNS.md](./DDNS.md)), with **Cloudflare** or **Namecheap
  (API)**. It does not need the hostname in its own list. Another provider, an unknown account or one without credentials is
  refused on save.
- **Automatic** uses the only account that can answer, for names in its zones. With several such accounts, or a name outside
  those zones, the port challenges are used: name the account on the route.
- Namecheap refuses a zone already at its record limit.
- `resolvers` overrides the nameservers the record is checked against, for split-horizon DNS.
- A route is one hostname, so there are no wildcards. Local-only names are never challenged.

## The engine

| | |
| --- | --- |
| Version | Caddy's **current release**, from `caddyserver.com/api/download`. **Update engine** is how a security fix reaches you. |
| Installing or updating | Refused while it runs: **Stop** it first. |
| Installed at | `.hh/.proxy/bin/hh-caddy` + `engine.json` (version, URL, size, date, sha256, checked before every start). |
| Your own build | Put it at that path **and delete `engine.json`**. DNS-01 needs the `acmeproxy` DNS provider in it. |
| Runs as | Its own process: a panel restart or `down` leaves it serving. |
| Admin API | Reachable by the panel only: a unix socket in a `0700` directory (loopback TCP on Windows). |
| Changes | A configuration that does not load leaves the running one in place. **Revert** goes back one change. |
| Stops with | **Stop** in the page, switching the proxy off, or `POST /api/proxy/stop`. |

## API

Routes: [API reference](./API_REFERENCE.md#proxy). Writes need the `proxy` scope.

- **To add, change or remove one route:** `POST /api/proxy/routes`, `PATCH` or `DELETE /api/proxy/routes/:id`.
- `PATCH /api/proxy` changes the settings, or **replaces the whole route list**.
- **A `200` means saved.** `applyError` in the answer says the engine did not apply it.
- A route sent without `access` keeps its rule; `"access": null` opens it to everyone.
- `POST /api/proxy/engine` takes `{ "version": "" }` for the current release.
- `PUT /api/proxy/certificates/:id` takes `{ label, certificate, privateKey }`.
- `/_acme/present` and `/_acme/cleanup` are the engine's own channel for DNS-01.

## Files

| Path | What |
| --- | --- |
| `.hh/.proxy/bin/` | The engine binary and the record of what was installed. |
| `.hh/.proxy/engine/current.json` | The generated configuration; `previous.json` is the one before. `0600`. |
| `.hh/.proxy/engine/` | Also the engine's certificate storage. |
| `.hh/.proxy/state/` | How the panel finds the running engine (`admin.json` and process state). |
| `.hh/.proxy/state/gate.json` | The key that signs app sign-ins, `0600`. Delete it with the panel stopped to sign everyone out of every app. |
| `.hh/.proxy/state/challenge.json` | The engine's DNS-01 credentials for the panel, `0600`. |
| `.hh/.proxy/tls/<id>.crt.pem` \| `<id>.key.pem` | One uploaded pair per entry (the key is `0600`). |
| `.hh/.logs/proxy.log` | The engine's own JSON output. |
