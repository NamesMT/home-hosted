# Dynamic DNS

Keeps hostnames pointed at this machine's public IP. The panel checks the address on an interval and calls a provider only
when it changed.

## CLI setup

Set a private, stable `HHOSTED_DDNS_SECRET` in the environment of the **panel process** before starting it.
Keep the same value across restarts. Setting it only in the shell that invokes the CLI will not change a running panel.

Run `hh ddns providers` to choose a provider. For example, with a Cloudflare zone:

```sh
hh ddns account cf --provider cloudflare
hh ddns credentials cf
hh ddns add home.example.com --account cf
hh ddns on
hh ddns status
```

Enter the API token at the hidden prompt and skip the legacy fields with Enter. For automation,
pipe a JSON object with the provider’s field names (for Cloudflare, `apiToken`) into
`hh ddns credentials cf --stdin`. Never put credentials in command arguments.

Use the same `-w <workspace>` throughout. Updates can start immediately if the workspace already
has DDNS enabled. `hh ddns off` pauses the entire workspace without deleting records. For dual stack, update the existing entry:

```sh
hh ddns settings --ipv6 on --interval 300
hh ddns edit home.example.com --types A,AAAA
hh ddns status
```

For IPv6 alone, use `--types AAAA` on `add` or `edit`. Only publish an AAAA record if
the detected IPv6 address reaches the intended service. Check the IPv6 firewall and listener ports
separately from IPv4 forwarding. To pause one entry, use `hh ddns edit home.example.com --enabled off`.

[All CLI settings, overrides and removal](CLI.md#dynamic-dns)

## Workspace settings

Set it up in **Workspace Settings → Dynamic DNS**: add an account, paste its credentials, add hostnames, then **Save
settings**. The credentials have their own save button.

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
| `intervalMs` | `300000` | How often the address is checked; at least `60000`. The settings box edits **seconds**. |
| `ipv4` / `ipv6` | on / off | Which families to detect. A record type needs its family on. |
| `ipv4.url` / `ipv6.url` | `""` | Use this one endpoint instead of the built-in detectors. |
| `ttl` | `1` | Default record TTL; `1` is automatic where supported. |
| `accounts[]` | — | `id` (lowercase, digits, `-`, `_`) and `provider`. |
| `domains[]` | — | `host`, `account`, `types` (`A`/`AAAA`, default `A`), `proxied` (default off; Cloudflare only), and optional `ttl`, `zone`, `enabled` (default on). |

- **`zone`** names the registered domain when the guess is wrong (`home.example.co.uk` is handled). It must contain the host.
- **Credentials** are in the workspace's `.secrets.json` (0600) by account `id`, sealed with `HHOSTED_DDNS_SECRET`. **Set
  your own**: the built-in default protects nothing, and the panel warns when it is used. Changing an account's provider or
  removing the account drops them.
- **A failure that a retry cannot fix** (bad credentials, an unknown hostname, an abuse block) marks that hostname *stopped*
  until its hostname, account or credentials change, the settings are saved, or you run a check.
- Only a public address is accepted. A provider call has 30 s, an address detector 10 s.
- The last confirmed address is in `.hh/<workspace>/.state/ddns.cache.json`. Saving credentials, or a hostname's `proxied`,
  `ttl` or `zone`, makes the next pass write again.

## Providers

| Provider | Record types | Credentials | Notes |
| --- | --- | --- | --- |
| **Cloudflare** | A, AAAA | API token (`Zone → DNS → Edit` and `Zone → Zone → Read`); or legacy email + global key | Record comments survive an update. |
| **Namecheap** | A | Dynamic DNS password | Under Advanced DNS → Dynamic DNS; not the account password. |
| **Spaceship** | A, AAAA | API key + secret | |
| **Porkbun** | A, AAAA | API key + secret key | |
| **GoDaddy** | A, AAAA | API key + secret | Optional `baseUrl` points at the OTE test environment. A 403 means the account may not use the API. |
| **Gandi** | A, AAAA | Personal access token (`pat_…`) | |
| **DigitalOcean** | A, AAAA | API token | |
| **deSEC** | A, AAAA | API token | |
| **DuckDNS** | A, AAAA | Account token | One token covers every subdomain. |
| **No-IP** | A, AAAA | Email + password | Override the `User-Agent` if yours is registered. |
| **Dynu** | A, AAAA | Username + password | `password` may be the SHA-256 hash. |
| **Hurricane Electric** | A, AAAA | Per-host DDNS key | |
| **FreeDNS (afraid.org)** | A, AAAA | The per-record "Direct URL" | Paste the whole URL or just its hash. |
| **Namecheap (API)** | — | API user + key + whitelisted IP | For [DNS-01](./REVERSE_PROXY.md#dns-01) **only**; updates no addresses. Whitelist the IP under Profile → Tools → Namecheap API Access; error `1017105` means it is not. |

Not supported: **Route 53** and **DreamHost**.

## Notifications

One message per pass that changed a record, and one per failed pass: `onDdns` in [NOTIFICATIONS.md](./NOTIFICATIONS.md).

## Adding a provider

`src/providers/ddns/<name>.ts` exports one `DdnsProvider`: its credential fields, the families it manages, and an `update()`
that makes one HTTP call and returns `{ ok, changed, message }` (`changed: false` when the record was already current).
Register it in `src/providers/ddns/index.ts`; the settings form and validation follow.
