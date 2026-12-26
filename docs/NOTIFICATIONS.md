# Notifications

home-hosted pushes supervision events to any number of **destinations** — Telegram chats and
webhooks, in one list. Settings are per workspace, in **Workspace Settings → Notifications**:

- **General** — which events fire, and the throttle. Set once.
- **Destinations** — where they go. Each has an on/off switch and an **Own settings** toggle: off (the
  default for a new one) follows the general block; on gives it its own toggles and throttle.

A send never blocks supervision, and one destination failing does not stop the others.

## Setup

1. Talk to [@BotFather](https://t.me/BotFather), run `/newbot`, and copy the token it prints.
2. In **Workspace Settings → Notifications → Destinations**, press **Add Telegram**.
3. Paste the token, press **Save token**, then **Detect chats**.
4. Send your bot a message from the chat you want alerts in (a bot cannot start a conversation), then
   pick that chat from the list or paste its id.
5. Press **Send a test**: the chat gets a message, and the panel shows the result.

A second chat is another **Add Telegram**, with its own bot token.

<details>
<summary><b>Doing it without the UI</b></summary>

```bash
TOKEN='123456:ABC...'
WS='?workspace=default'   # every notifications route is workspace-scoped; omit for the default one

curl -X PUT "http://127.0.0.1:3999/api/notifications/destinations/alerts/token$WS" \
  -H 'content-type: application/json' -H "Authorization: Bearer $HH_TOKEN" \
  -d "{\"botToken\":\"$TOKEN\"}"

# which chats can this bot see (after you message it once)?
curl -X POST "http://127.0.0.1:3999/api/notifications/destinations/alerts/detect-chats$WS" \
  -H 'content-type: application/json' -H "Authorization: Bearer $HH_TOKEN" \
  -d "{\"botToken\":\"$TOKEN\"}"

curl -X POST "http://127.0.0.1:3999/api/notifications/destinations/alerts/test$WS" \
  -H 'content-type: application/json' -H "Authorization: Bearer $HH_TOKEN" \
  -d '{"chatId":"123456789"}'
```

Each route names a destination id (`alerts` here), and the token is stored under it. `detect-chats`
accepts a token, so one can be tried before it is saved; `DELETE …/destinations/alerts/token` removes
it.

</details>

## What it sends

| event | toggle | default |
| --- | --- | --- |
| a server gave up restarting | `onCrash` | ✅ |
| a server exceeded its memory limit | `onCrash` | ✅ |
| a deploy failed | `onCrash` | ✅ |
| a [job](./JOBS.md) run failed, timed out or did not start | `onCrash` | ✅ |
| a health check is failing | `onUnhealthy` | ✅ |
| a server was force-restarted (health timeout) | `onForcedRestart` | ✅ |
| a force-restarted server is serving again | `onForcedRestart` | ✅ |
| a server recovered | `onRecovered` | ⬜ |
| host thresholds breached, and recovered | `onHost` | ✅ |
| a [dynamic DNS](./DDNS.md) record changed, or a pass failed | `onDdns` | ✅ |
| the [scheduled backup](./BACKUPS.md#automatic-backups) started failing, and works again | `onBackup` | ✅ |
| a certificate is close to its end and nothing renewed it, and it is renewed | `onCertificate` | ✅ |
| who can reach the panel, or what it exposes, changed | `onAccess` | ✅ |

A job that succeeded or that a person stopped sends nothing. A **forced restart** is two messages: the
restart, then its outcome (serving again, or a crash). Host thresholds — disk, memory, swap, load,
temperature — are set in **Global settings → Host vitals**.

### Quiet hours

**Workspace Settings → Notifications → Quiet hours** (`notifications.quietHours: { "from": "22:00", "to": "07:00" }`,
by the clock of the panel's machine) holds alerts and sends them as **one message** when the hours end:

```text
🌙 while it was quiet
02:10 Blog (blog) health check failing ×3, recovered since: HTTP 502
03:00 Backup (backup) failed: no space left
```

Two kinds are still sent at once: a server that **gave up restarting**, and a **change of who can reach the
panel**. Held alerts survive a restart of the panel, and more than fit in one message come in several. The webhook `reason` is `quiet-summary`. The hours belong to
one workspace, so set them in each that should be quiet; panel-wide alerts follow each workspace's own.

### Snoozing one server

```bash
home-hosted snooze web 2h     # 30m, 2h, 3d; a week at most
home-hosted snooze web        # until when?
home-hosted snooze web off
```

Also in the server's **⋯** menu, as `POST /api/servers/:id/snooze` with `{ "minutes": 120 }`, and for agents as
`snooze_server`. Nothing about that server is sent meanwhile, except that trouble you were already told of is
over. When the time is up, or you end it, you are told only if something went wrong **and the server is still in
trouble**, or a deploy failed. Host, DNS, backup and job alerts are not about a
server, so they are not silenced.

### Panel-wide alerts

Host vitals, scheduled backups, certificates and panel access belong to the panel, not to one workspace, so **every
workspace's** destinations get them. Switch the toggle off where you do not want them.

- **Scheduled backup**: one message when it starts failing, with the reason, and one when it works
  again. Further failures in between are silent. Output of a `dump` hook is left out, since it may hold
  a credential; the Backups settings show it. A backup you take by hand sends nothing, and switching the
  schedule off closes the alert silently. A failing [copy off the machine](./BACKUPS.md#a-copy-off-the-machine) of a scheduled archive is told the
  same way. The message names the archive, not the reason, which can quote what the command printed.
- **Certificate**: one message when **14 days** are left, or a sixth of its lifetime when that is less
  (a 6-day certificate: 1 day), and one when its names have a good certificate again. It watches what
  enabled [proxy routes](./REVERSE_PROXY.md#https) serve, and the panel's own TLS pair:
  - An automatic certificate renews with a third of its lifetime left (30 days of 90), so a message
    means renewal has been failing for about two weeks. It must stay that way for an hour first, so an
    engine that was off gets time to renew.
  - One certificate on several names or routes is one message; certificates found together share one.
  - The engine's own CA (local names, and the fallback) and a name that never got a certificate send
    nothing; the Reverse Proxy page shows those.
  - A route that is removed or disabled closes its alert silently.
- **Panel access**: one message, within about ten seconds, naming what changed and who asked:
  - an account that was created, removed, disabled, given other scopes or limits, temporary access or a
    new secret;
  - the sign-in settings, the panel's address, port, allowed hosts and TLS switch;
  - the proxy's switch and ports, and a route that was added, removed or changed;
  - an account used from a network it was never used from (`/24` for IPv4, `/64` for IPv6), by sign-in or
    by a script. An account that keeps changing networks is told of less and less often, down to once a
    day. Requests from this machine are ignored. Behind a proxy the panel does not trust (`trustProxy`),
    every request seems to come from the proxy;
  - a recovery code that was used, and five wrong codes in a row, at an account with two-step sign-in.

  It compares what is stored, so a change made by the CLI, by hand or while the panel was off counts too.
  Someone with the `config` scope can switch this alert off first; the
  [audit log](./SECURITY.md#who-changed-what) still records it.
- What was sent is kept in `.hh/.alerts/`, so a panel restart repeats nothing.
- The cooldown below does not apply to these three. A message no destination accepted is tried again
  after 5 minutes, then ever more slowly, up to once a day.

## Webhooks

A webhook destination is a URL, a method (`POST` or `PUT`), a body format and a set of headers. It
covers every service other than Telegram:

| | URL | Body | Headers |
| --- | --- | --- | --- |
| **ntfy** | `https://ntfy.sh/<topic>` | `plain text` | `Title: home-hosted`, `Priority: default`, and `Authorization: Bearer <token>` when the topic needs one |
| **Discord** | your webhook URL | `JSON` | none — the payload fills `content` |
| **Slack** | your webhook URL | `JSON` | none — the payload fills `text` |
| **anything else** | your URL | either | whatever it needs |

The JSON body carries the event under several names (`text`, `content`, `title`, `message`, `reason`,
`server`, `label`, `at`), so a receiver reads whichever it knows. `workspaceId` names the workspace the
server or job belongs to (absent on a test send). With more than one workspace, the message names the
server as `workspace/server`. `format: text` sends the message alone, which is what ntfy expects.

Headers are `Name: value` per line, split on the **first** colon. `${ENV}` expands in the URL and the
values, so a token can stay out of `settings.json`:

```json
{ "headers": "Authorization: Bearer ${HH_WEBHOOK_TOKEN}" }
```

The variable is read from the panel's environment. A literal token works too, but then it sits in the
workspace's `settings.json`, is shown on the settings page, and is carried by every backup.

- **A redirect is not followed**, since it would hand your headers to another address. The send fails
  naming the `Location`; set the URL to that address.
- **Header values are bytes up to `0xFF`**: Latin-1 (`Serveur arrêté`) is fine, but an emoji or a name
  with a space is refused. For such a title, use `format: json` and let the receiver read `title`, or
  ntfy's encoded form, `Title: =?UTF-8?B?8J+UtA==?=`.
- A header named `Content-Type` (any case) **replaces** the default rather than being sent beside it.
- **Send a test** uses the values *in the form*, saved or not.
- Two destinations cannot share an `id`, and a webhook with a missing or non-http(s) URL is refused on
  save.

**The panel will send to any address you give it, including one on your own network** — no
allow-list, because alerting a LAN service is a normal home setup. This is no escalation: a credential
that can save a webhook (`config` scope) can already declare a server that runs any command
([SECURITY.md](./SECURITY.md)). Still, **do not paste a URL you did not write yourself.**

## Where the token lives

In the workspace's `.hh/<workspace>/.secrets.json` (mode `0600`), keyed by destination id — never in a
config file. `GET /api/settings/workspace` reports only `tokenSet: true|false`.

## Delivery failures and throttling

A failure is logged and its result shown on that destination's row, so a wrong chat id or an
unreachable URL is visible rather than silently swallowing alerts.

`cooldownMs` (default two minutes) throttles per **destination, server and reason**, so a flapping
process cannot flood one destination and one destination's window never silences another. Its box
edits **seconds**; `0` turns the throttle off.

- The window lives in the panel's memory, so the first alert after a panel restart is always sent.
- A failed send does not start the window, so the next alert still goes out.
- A state change inside the window is not lost: if a server goes unhealthy, recovers and goes unhealthy
  again, the state it ends in is sent when the window closes. A flap that ends where it began stays
  one message.

