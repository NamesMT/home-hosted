# Notifications

home-hosted sends events to **destinations**: Telegram chats and webhooks. Settings are per workspace, in **Workspace
Settings → Notifications**:

- **General**: which events are sent, and the throttle.
- **Destinations**: where they go. **Own settings** gives one its own events and throttle; otherwise it follows General.

A slow or failing destination delays neither the servers nor the other destinations.

## Setup

1. Talk to [@BotFather](https://t.me/BotFather), run `/newbot`, and copy the token.
2. In **Workspace Settings → Notifications → Destinations**, press **Add Telegram**.
3. Paste the token, press **Save token**, then **Detect chats**.
4. Send your bot a message from the chat you want alerts in, then pick that chat or paste its id.
5. Press **Send a test**.

Each further chat is another **Add Telegram**, with its own bot token.

Without the UI, where `alerts` is the destination's id:

```bash
TOKEN='123456:ABC...'
WS='?workspace=default'   # omit for the default workspace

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

`DELETE …/destinations/alerts/token` removes the token.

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

A job that succeeded or that a person stopped sends nothing. Host thresholds (disk, memory, swap, load, temperature) are in
**Global settings → Host vitals**.

### Quiet hours

**Quiet hours** (`notifications.quietHours: { "from": "22:00", "to": "07:00" }`, by the panel machine's clock) holds alerts
and sends them together when the hours end:

```text
🌙 while it was quiet
02:10 Blog (blog) health check failing ×3, recovered since: HTTP 502
03:00 Backup (backup) failed: no space left
```

- **Still sent at once:** a server that gave up restarting, and a change of who can reach the panel.
- Held alerts survive a panel restart. More than fit in one message come in several. The webhook `reason` is
  `quiet-summary`.
- Set the hours in each workspace that should be quiet. Panel-wide alerts follow each workspace's own.

### Snoozing one server

```bash
home-hosted snooze web 2h     # 30m, 2h, 3d; a week at most
home-hosted snooze web        # until when?
home-hosted snooze web off
```

Also in the server's **⋯** menu, `POST /api/servers/:id/snooze` with `{ "minutes": 120 }`, and the MCP tool `snooze_server`.

- Meanwhile you are told only that trouble you already knew of is over.
- Afterwards you are told if a deploy failed, or if something went wrong **and the server is still in trouble**.
- Host, DNS, backup and job alerts are not silenced.

### Panel-wide alerts

Host vitals, scheduled backups, certificates and panel access go to **every workspace's** destinations. Switch the toggle
off where you do not want them.

**Scheduled backup.** One message when it starts failing, with the reason, and one when it works again. The output of a
`dump` hook is left out; the Backups settings show it. A failing
[copy off the machine](./BACKUPS.md#a-copy-off-the-machine) is told the same way, without the reason. A backup you take by
hand sends nothing.

**Certificate.** One message when **14 days** are left (or a sixth of a shorter lifetime), and one when the name has a good
certificate again. It covers enabled [proxy routes](./REVERSE_PROXY.md#https) and the panel's own TLS pair.

- An automatic certificate should renew with a third of its lifetime left, so a message means renewal has failed for about
  two weeks.
- The engine's own CA, and a name that never got a certificate, send nothing: see the Reverse Proxy page.

**Panel access.** One message, within about ten seconds, that names what changed and who asked:

- an account created, removed or disabled, or given other scopes or limits, temporary access or a new secret;
- the sign-in settings, the panel's address, port, allowed hosts or TLS switch;
- the proxy's switch or ports, or a route added, removed or changed;
- an account used from a new network (`/24` for IPv4, `/64` for IPv6). One that keeps changing networks is told of less and
  less often. Requests from this machine are ignored. Behind a proxy the panel does
  [not trust](./SECURITY.md#behind-a-proxy), every request seems to come from the proxy;
- a recovery code used, or five wrong codes in a row, at an account with two-step sign-in.

Changes by the CLI, by hand or while the panel was off count too. Someone with the `config` scope can switch this alert off;
the [audit log](./SECURITY.md#who-changed-what) still records it.

A panel restart repeats none of these (`.hh/.alerts/`), and the throttle does not apply to backup, certificate and access
alerts. One that no destination accepted is tried again after 5 minutes, then ever more slowly.

## Webhooks

A webhook is a URL, a method (`POST` or `PUT`), a body format and headers:

| | URL | Body | Headers |
| --- | --- | --- | --- |
| **ntfy** | `https://ntfy.sh/<topic>` | `plain text` | `Title: home-hosted`, `Priority: default`, and `Authorization: Bearer <token>` when the topic needs one |
| **Discord** | your webhook URL | `JSON` | none |
| **Slack** | your webhook URL | `JSON` | none |
| **anything else** | your URL | either | whatever it needs |

The JSON body has `title`, `message`, `text` and `content` (each the title and the message), `reason`, `server` and `label`
(`null` when it is not about a server), `at` and `workspaceId` (absent on a test). With more than one workspace the message names the server as `workspace/server`.
`format: text` sends the message alone.

Headers are one `Name: value` per line. `${ENV}` expands in the URL and the header values, from the panel's environment.
**A literal token** is shown on the settings page and is in every backup.

```json
{ "headers": "Authorization: Bearer ${HH_WEBHOOK_TOKEN}" }
```

- **A redirect is not followed.** The failure names its `Location`: set the URL to that.
- **Header values are Latin-1**; an emoji is refused. For such a title use `format: json`, or ntfy's encoded form,
  `Title: =?UTF-8?B?8J+UtA==?=`.
- A `Content-Type` header replaces the default.
- **Send a test** uses the values in the form, saved or not.
- A repeated destination `id`, or a missing or non-http(s) URL, is refused on save.
- **The panel sends to any address you give it, your own network included.** Do not paste a URL you did not write.

## Where the token lives

In `.hh/<workspace>/.secrets.json` (0600), by destination id. `GET /api/settings/workspace` reports only `tokenSet`.

## Delivery failures and throttling

A failure is logged and shown on that destination's row.

`cooldownMs` (default two minutes; the box edits **seconds**; `0` is off) limits messages per **destination, server and
reason**.

- The first alert after a panel restart is always sent. A failed send does not start the wait.
- If a server's state changes during the wait, the state it ends in is sent when the wait is over. One that ends where it
  began stays one message.
