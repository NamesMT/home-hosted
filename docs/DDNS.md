# Dynamic DNS

Keep a list of hostnames pointed at this machine's public IP. The panel checks the address on an
interval and calls a provider only when it changed. The last confirmed address per hostname is kept in
`.hh/<workspace>/.state/ddns.cache.json`, so a restart does not cause a write. Saving an account's
credentials, or editing a hostname's `proxied`, `ttl` or `zone`, makes the next pass write again.

**Workspace Settings → Dynamic DNS** is the whole setup: add an account, paste its credentials, add
hostnames. The section is saved by the page's **Save settings**; the credentials button saves on its
own, being a secret.

```json
{
  "ddns": {
    "enabled": true,
    "intervalMs": 300000,
    "ipv4": { "enabled": true, "url": "" },
    "ipv6": { "enabled": false, "url": "" },
    "ttl": 1,
    "accounts": [
      { "id": "cf", "provider": "cloudflare" }
    ],
    "domains": [
      { "host": "home.example.com", "account": "cf", "types": ["A"] },
      { "host": "vpn.example.com", "account": "cf", "types": ["A", "AAAA"], "proxied": true }
    ]
  }
}
```

| Field | Default | Notes |
| --- | --- | --- |
| `enabled` | `false` | Nothing runs until this is on. |
| `intervalMs` | `300000` | How often the public address is re-checked; at least `60000`. The settings box edits it in **seconds**. |
| `ipv4` / `ipv6` | on / off | Which families to detect. A family must be on for its record types. |
| `ipv4.url` / `ipv6.url` | `""` | Use this one endpoint instead of the built-in detectors. |
| `ttl` | `1` | Default record TTL; `1` is automatic where supported. |
| `accounts[]` | — | `id` (lowercase, digits, `-`, `_`; keys the credentials) and `provider`. A `label` from an earlier release is still accepted, and not shown. |
| `domains[]` | — | `host`, `account`, `types` (`A`/`AAAA`, default `A`), `proxied` (default off; Cloudflare only), and optional `ttl`, `zone`, `enabled` (default on). |

`zone` pins the registered domain, for a provider that must be told the apex when the guess is wrong
(`home.example.co.uk` is handled; an unusual suffix may not be). It must contain the host — a typo is
refused on save rather than writing to a domain that is not yours.

**Credentials** live in the workspace's `.secrets.json` (0600), keyed by account `id`, never in a
config file. They are sealed with AES-256-GCM under `HHOSTED_DDNS_SECRET` — set your own; the built-in
default only stops a casual read, and the panel logs a warning when it uses it. An account changed to a
different provider does not keep the old secret, and removing an account drops its credentials on the
next save.

**Failures.** Each provider call has a 30 s deadline, and each address detector 10 s. Detection only
accepts a public address (private, CGNAT, documentation, benchmarking and multicast ranges are
refused). A refusal that retrying cannot fix — bad credentials, an unknown hostname, an abuse block —
**stops** that hostname: its row stays an error marked *stopped* until its hostname, account or
credentials change, the settings are saved, or you run a check.

## Providers

| Provider | Record types | Credentials | Notes |
| --- | --- | --- | --- |
| **Cloudflare** | A, AAAA | API token (`Zone → DNS → Edit` and `Zone → Zone → Read`); or legacy email + global key | Zones and record ids are discovered, then cached. Updates use `PATCH`, so comments survive. |
| **Namecheap** | A | Dynamic DNS password | Router-style Dynamic DNS, not the XML API. The password is under Advanced DNS → Dynamic DNS — not the account password. |
| **Spaceship** | A, AAAA | API key + secret | Uses the DNS API's record-set upsert. |
| **Porkbun** | A, AAAA | API key + secret key | Read-then-upsert by name and type. |
| **GoDaddy** | A, AAAA | API key + secret | Optional `baseUrl` points at the OTE test environment. A 403 means the account is not eligible for the API. |
| **Gandi** | A, AAAA | Personal access token (`pat_…`) | LiveDNS RRset update. |
| **DigitalOcean** | A, AAAA | API token | Lists records, then updates the one it found. |
| **deSEC** | A, AAAA | API token | `update.dedyn.io`, HTTP Basic with the hostname. |
| **DuckDNS** | A, AAAA | Account token | One token covers every subdomain. |
| **No-IP** | A, AAAA | Email + password | Sends a recognised `User-Agent`; override it if yours is registered. |
| **Dynu** | A, AAAA | Username + password | `password` may be the SHA-256 hash. |
| **Hurricane Electric** | A, AAAA | Per-host DDNS key | `dyn.dns.he.net`. |
| **FreeDNS (afraid.org)** | A, AAAA | The per-record "Direct URL" | Paste the whole URL or just its hash. |
| **Namecheap (API)** | — | API user + key + whitelisted IP | For **DNS-01 only**: it answers a certificate challenge and updates no addresses. The IP must be whitelisted under Profile → Tools → Namecheap API Access; error `1017105` means it is not. |

Not supported: **Route 53** and **DreamHost** (no public DNS API).

## Notifications

One message per pass that changed a record, and one per failed pass, under the
*Dynamic DNS changed or failed* switch (`onDdns`) — see [NOTIFICATIONS.md](./NOTIFICATIONS.md).

## Adding a provider

`src/providers/ddns/<name>.ts` exports one `DdnsProvider`: its credential fields, the families it can
manage, and an `update()` that makes one HTTP call and returns `{ ok, changed, message }`. Register it
in `src/providers/ddns/index.ts`; the settings form and validation follow from that metadata. Return
`changed: false` when the record was already current, so the panel can skip the write.
