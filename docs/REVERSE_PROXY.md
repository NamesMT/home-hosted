# Reverse proxy

Expose the whole stack through one engine with automatic HTTPS: `git.example.com` →
your Gitea entry, `media.example.com` → Jellyfin, `panel.example.com` → this panel.

The engine is **Caddy**, downloaded and supervised by the panel. You never edit its
configuration — the panel generates it from the route table and applies it atomically: a
configuration that does not load leaves the running one in place.

Setup is **Others → Reverse Proxy** in the sidebar, or [`home-hosted proxy`](./CLI.md#reverse-proxy).

## Quick start

1. **Install the engine** — one button, the current Caddy release, into
   `$HHOSTED_HOME/.hh/.proxy/bin/`. The version the binary reports is shown afterwards.
2. **Set the ports** — `80` and `443` by default, plus the ACME account e-mail.
3. **Add a route** — a hostname and a target.
4. Point the hostname's DNS at this machine ([Dynamic DNS](./DDNS.md) can do that) and switch the
   proxy on.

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

That block lives in `$HHOSTED_HOME/.hh/settings.json` — the panel writes it for you.

## Ports

`80` and `443` are what automatic HTTPS wants: a certificate is issued over an ACME challenge on
one of them. Binding below 1024 needs a privilege. On Linux:

```sh
sudo setcap 'cap_net_bind_service=+ep' "$HHOSTED_HOME/.hh/.proxy/bin/hh-caddy"
```

**Run it again after every engine install or update.** The permission belongs to the file, and an update
puts a new file in its place, so the engine then fails to bind `80` and `443` until you do.
`home-hosted proxy install` prints the command.

Otherwise use **4480/4443** — one click in the page, or `httpPort`/`httpsPort` — and forward
`80 → 4480` and `443 → 4443` on your router.

A port a stranger holds is refused before anything is started, and no listener the panel did not
start is ever killed. A process carrying a file capability (the `setcap` above) hides its sockets
from `lsof` and the OS, so the panel recognises its own engine from the configuration it applied and
the engine's nanny state; a stranger holding a capped process's ports is reported without a pid.

## Routes

| Field | Notes |
| --- | --- |
| `id` | Stable name, `[a-z0-9_-]`. |
| `host` | The public hostname, matched without regard to case. A local-only name (`gitea.lan`, `box`, an IP) gets the engine's own CA instead of a public certificate. |
| `enabled` | A disabled route stays configured but is not served. |
| `target` | `server` (a supervised entry), `panel` (this control panel), `external` (any `host:port`). |
| `workspace` + `server` | For `target: "server"` — an id is only unique inside its workspace. The upstream address is resolved live; a stopped entry leaves the hostname dark and the page says so. |
| `url` | For `target: "external"`, e.g. `http://10.0.0.5:8080`. Without a port the scheme's default is used. A host and port only: an upstream with a path, query or credentials is refused. An `https://` upstream's certificate is verified against the system trust store. |
| `path` | Optional prefix, so one hostname can serve several apps. `app`, `/app`, `/app/` and `/App` are the same prefix, so two routes spelling it differently on one host are refused as a clash. The longest matching prefix wins; a route with no path takes what is left. |
| `tls` | `auto` (default), `off`, `manual` — see [HTTPS](#https). |
| `upstreamSkipVerify` | Optional, off by default. On, an `https://` upstream's certificate is not verified — for a homelab upstream with a self-signed certificate, at the cost of accepting an impostor too. |
| `access` | Optional: who may open it, instead of everyone — see [Who may open an app](#who-may-open-an-app). |
| `dnsAccount` | Optional `workspace/account` for a DNS-01 challenge (see [DNS-01](#dns-01)). |

A route that cannot be served — its server was removed, its upstream is unusable, or a `manual`
route has no valid pair — is left out of the engine and the page says why on that row; every other
route keeps serving. A save that adds or changes such a route while the proxy is on is refused
instead.

**A route pointing at the panel is exposure.** It is held to the same rule as binding the listener
beyond loopback — authentication on and your own secret, not the first-run
one ([SECURITY.md](./SECURITY.md)) — or the save is refused, whatever its `tls`. An `external` route
whose upstream is the panel's own listener (`127.0.0.1`, `localhost`, `[::1]` or `0.0.0.0` on the
panel's port) counts too, and so does a restore. If a running engine's panel routes stop meeting the
rule, the engine drops those and keeps serving the rest, with the reason shown as the proxy's error.

## Who may open an app

A route is open to everyone who can reach the hostname. For an app with no login of its own, or one you do not
trust to face the internet, give the route an `access` rule: in the route's form, or

```bash
home-hosted proxy edit jellyfin --sign-in                        # ask for a panel account
home-hosted proxy edit jellyfin --networks 192.168.1.0/24        # and let the home network in without one
home-hosted proxy edit jellyfin --open                           # everyone again
```

```json
{ "id": "jellyfin", "host": "media.example.com", "target": "server", "workspace": "default", "server": "jellyfin", "access": { "signIn": true, "networks": ["192.168.1.0/24"] } }
```

- **`signIn`** shows a sign-in page on the app's own hostname, with [two-step sign-in](./SECURITY.md) where the account
  has it (an account sets that up in the panel, so one with only `apps` cannot). The account needs the **`apps`** scope (`admin` includes it) and its workspace and server limits apply.
  For someone who should open one app and nothing in the panel:
  `home-hosted account create sam --scope apps --servers jellyfin`. An account with a limit opens no `external` route.
- **`networks`** lets addresses and ranges in with no sign-in. Without `signIn`, everyone else is refused. Behind a CDN or
  a tunnel every visitor has *its* address, so do not list that one.
- A sign-in lasts 7 days, for that hostname, through panel restarts. Any change to the account ends it, and
  `/.home-hosted/sign-out` on the app's hostname signs out. An open WebSocket stays until it closes.
- **While the panel is down, a route with `signIn` answers `502`**: nobody could check the visitor. Open routes and
  `networks` keep working.
- **A program cannot sign in** (a phone app, a Git client, a webhook). Let its network in, or give the path it
  uses a route of its own without `access`, such as `/api`.
- **Only the proxy is guarded.** Leave the app bound to `local`, or its own port stays open to your network.
- With `tls: "off"` the secret crosses the network unencrypted, unless something in front adds HTTPS.
- A route to the panel takes `networks` only: it has its own sign-in.

## Apps that sleep

A server with [`onDemand`](./SERVERS.md#starting-on-the-first-visit) is started by the first visitor of its route and
stopped when nobody comes. Its route reads "asleep" meanwhile. Visits are counted from a log per hostname under
`.hh/.proxy/state/visits/` that holds times and status codes, not addresses or pages.

Each start and stop loads a new engine configuration. So that this does not cut every app's open connections at once,
they get 5 minutes to end while any route leads to such a server; that includes those of a route you just closed off.

## HTTPS

| `tls` | What it means |
| --- | --- |
| `auto` | A public name gets a Let's Encrypt certificate (HTTP-01 or TLS-ALPN-01, renewed in the background). A local-only name gets the engine's own locally-trusted CA, and the public CA is never asked. |
| `off` | Plain HTTP on the http port, no certificate. |
| `manual` | One of the [uploaded pairs](#uploaded-certificates), whichever covers the hostname. With no pair covering it, the route is not served (and refused at save). |

`email` is required as soon as a route uses a public hostname; it registers the ACME account.
`staging` uses the ACME staging endpoint while you test: the certificates are untrusted, but no rate
limit is burnt. ZeroSSL is not offered (it needs an EAB key the panel does not collect).

With the proxy on 4480/4443, **80 has to reach 4480 and 443 has to reach 4443**, or the CA never
sees the challenge and the name never gets its certificate.

The route table shows where each name stands: *issued* · *pending* · *failed* (with the engine's
reason) · *local* (the engine CA) · *uploaded*. A certificate that nears its end unrenewed also
[sends a notification](./NOTIFICATIONS.md#panel-wide-alerts).

- **A name with no certificate yet is still reachable**: the handshake completes with an untrusted
  certificate from the engine's own CA, and plain HTTP answers with a page naming the ports to forward.
  The panel re-applies the configuration when the certificate arrives.
- **A name the CA will not issue for** reads **Fell back to Local CA** and is served with an untrusted
  certificate while the engine keeps trying on its own — next attempt about **8 hours** later, with
  no restart.
- **A local-only name** (`.lan`, an IP, `localhost`) is signed by the engine's own CA and reads
  **local — signed by the engine's own CA** once that exists (**waiting for the CA** until then).
- **Force retry certificate** (on a fell-back row) asks the CA again at once without restarting the
  engine: the panel briefly reloads without that hostname, drops its stored certificate and puts the
  routes back. It is refused when removing that hostname would leave nothing served — add another
  working route first.
- A **removed** route's certificate is dropped on the next apply; a **disabled** route keeps its own.
- A hostname **no route claims** gets a page saying so on both ports. A visitor with no hostname (a
  bare IP on the HTTPS port) gets that page after a certificate warning.

### The engine's root certificate

A route with `tls: "auto"` on a **local-only name** (`gitea.lan`, an IP) is signed by the engine's own
CA. For a browser on this machine to trust it, the engine — not the panel — adds that CA's root to the
**trust store**: the system's (`/etc/ssl/certs` on Linux, the login keychain on macOS, `certutil` on
Windows), and Firefox's and Java's where it finds them. **Without such a route nothing is added**: the
certificate shown for an unknown or not-yet-issued name stays untrusted, on this machine too.

<details>
<summary>When it is installed, and how to remove it</summary>

- The root is installed when the first local-only route is applied, with no engine restart. On Linux that
  needs `sudo`: the engine logs `installing root certificate (you might be prompted for password)`, and
  if it cannot, it logs the failure and serves the route with a certificate this machine does not trust.
- It is one root per engine data directory, so **a second home-hosted home on one machine installs a
  second one**.
- **It is never removed for you**, not when the last local-only route goes and not when you delete the
  home's `.hh`. Releases before 0.28 installed it for any HTTPS route, so it may be there without a
  local-only name. To remove it, before deleting `.hh`:

  ```bash
  cd "${HHOSTED_HOME:-$HOME/.home-hosted}/.hh/.proxy"
  ./bin/hh-caddy untrust --cert engine/data/pki/authorities/local/root.crt
  ```

  It asks for your password where the system store needs it. While a local-only route is served, the
  engine adds the root again at its next start or configuration change.

</details>

## Uploaded certificates

**Uploaded certificates** takes as many PEM pairs as you have names: add one per hostname, label it, and
set the route's TLS to *Uploaded certificate* (`tls: "manual"`). The engine serves each pair to the name
it covers. A pair cannot be removed while a route still serves it.

The panel shows each pair's subject, issuer, expiry and the hostnames it covers (SANs, wildcards
included), and marks a pair no route uses. A pair that is expired, not yet valid, or whose key does
not match its certificate is never served, and a route asking for it is refused with the reason. A
pair edited on disk is re-read on the next look; **Apply** reloads the engine with it.

## DNS-01

DNS-01 is the way round a router that will not forward 80 and 443: a certificate with **no inbound
port at all** — behind CGNAT, or on a host only reachable over VPN. (A route is one hostname, so it
issues no wildcards.) Turn it on in the page and point routes at a DNS account:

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

The account is one from **Workspace Settings → Dynamic DNS** ([DDNS.md](./DDNS.md)), with the same
credentials. It does not need the hostname in its own list: the account names the zone, the route
names the subject. Routes may name different accounts, so names in two zones at two registrars each
get the right one.

Leave a route on **Automatic** and it uses the only account that can answer a challenge, for a name
inside that account's zones (those of its Dynamic DNS hostnames, and of any route naming it
explicitly). A name outside them, or any name when more than one account could answer, keeps the port
challenges — pick the account on the route instead. Local-only names are never challenged.

Only a provider that can write a `TXT` record can answer: today **Cloudflare** and **Namecheap
(API)** — a separate provider from Namecheap's Dynamic DNS password, which cannot write TXT records.
An unknown account, one whose provider cannot write TXT, or one with no credentials stored is refused
when you save. Namecheap's API rewrites the whole zone per write, so the panel refuses rather than
add a record to a zone already at its limit.

The engine holds no DNS credentials: it asks the panel over loopback, with credentials the panel
generated, and the panel writes and later removes the `_acme-challenge` record. So DNS-01 needs the
panel bound to `local` or `lan` (a panel bound to one address is dialled there). `resolvers`
overrides the nameservers the engine checks the record against — what split-horizon DNS needs.

## The engine

| | |
| --- | --- |
| Comes from | Caddy's own build service (`caddyserver.com/api/download`), at **its current release** — the panel pins no version, so **Update engine** is how a security fix reaches you. A release that changes Caddy's JSON schema may need a panel update first. |
| Carries | The `acmeproxy` DNS provider, which DNS-01 needs. An engine installed by an older release is refused with *update the engine*. |
| Installed at | `.hh/.proxy/bin/hh-caddy` + `engine.json` (version, URL, size, date, sha256). A download redirected off https or off `caddyserver.com` is refused. |
| Replaceable | Drop any `hh-caddy` build at that path **and delete `engine.json`**, and the panel runs it as *a path configured by hand*. A downloaded engine is checked against its recorded sha256 before every start. Installing or updating is refused while the engine runs — **Stop** it first. |
| Runs as | A child of the panel's nanny, like a `persistent: true` entry: a panel restart or `down` leaves it serving, and the panel reattaches on the next boot. |
| Admin API | Opened to the panel only: a unix socket in a `0700` directory (loopback TCP on Windows). |
| Reloads | Atomic. The previous applied revision is kept, so **Revert** goes back one change; it passes the same exposure and port checks as an apply. |
| Stops with | **Stop** in the page, switching the proxy off (in the page, `settings.json`, or a restore), or `POST /api/proxy/stop`. It never stops or restarts itself — a configuration the engine refuses needs a person, not a retry loop. |

## API

The routes are in the [API reference](./API_REFERENCE.md#proxy); writes need the `proxy` scope.

- `PATCH /api/proxy` changes the settings or replaces the route list, then applies. A `200` means saved;
  `applyError` in the answer says the engine did not apply it.
- `POST /api/proxy/routes`, `PATCH` and `DELETE /api/proxy/routes/:id` add, change or remove one route and leave
  the others alone.
- A route sent without `access` keeps its rule, so a client that does not know the field cannot open an app;
  `"access": null` opens it.
- `POST /api/proxy/engine` takes `{ "version": "" }` for the current release.
- `PUT /api/proxy/certificates/:id` takes `{ label, certificate, privateKey }`.
- `POST /_acme/present` and `/_acme/cleanup` are the engine's own DNS-01 channel: loopback only, behind
  credentials the panel generated.

## Files

| Path | What |
| --- | --- |
| `.hh/.proxy/bin/` | The engine binary and the record of what was installed. |
| `.hh/.proxy/engine/current.json` | The generated configuration; `previous.json` is the revision before it. Both `0600`: with DNS-01 on they carry the challenge credentials. |
| `.hh/.proxy/engine/` | Also the engine's certificate storage, pinned away from `$HOME`. |
| `.hh/.proxy/state/` | The nanny's spec and state, and `admin.json` (how to reach a running engine). |
| `.hh/.proxy/state/gate.json` | What the engine shows when it asks who a visitor is, and the key that signs their cookies, `0600`. Delete it with the panel stopped to sign everyone out of every app. |
| `.hh/.proxy/state/challenge.json` | The credentials the engine presents to `/_acme`, `0600`; only with DNS-01 on. |
| `.hh/.proxy/tls/<id>.crt.pem` \| `<id>.key.pem` | One uploaded pair per entry (the key is `0600`). |
| `.hh/.logs/proxy.log` | The engine's own JSON output. |
