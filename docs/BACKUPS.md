# Backups

One `.zip` holds the panel and the workspaces you pick — settings, servers, **jobs**, secrets and the
data each entry declares — and puts it back, on this machine or a blank one. Plain, or AES-256 with a
password. **Global settings → Backups**, or the CLI:

```bash
home-hosted backup list
home-hosted backup create --all --confirm
home-hosted backup create --all --exclude global:secrets --confirm
home-hosted backup restore <name> --all --confirm
home-hosted backup restore --from /media/usb/x.zip --all --confirm
home-hosted backup create --all --encrypt --confirm   # asks for an archive password, without echo
```

An encrypted archive's password comes from `HHOSTED_BACKUP_PASSWORD` (for a script), or a prompt:
`--encrypt` asks on `create`, and `restore` asks when the archive needs one. `--password <text>` still
works but warns — it lands in shell history and the process list.

The CLI works with the panel **stopped**, which is when you usually need it. Without `--confirm`,
`create` and `restore` plan first: at a terminal they ask, and without one (cron, CI) they print the
plan and exit 1, so an unattended job never mistakes a plan for a backup. `--json` without `--confirm`
prints just the plan. Over the HTTP API, `POST /api/backups` creates at once, and a restore plans
unless `?confirm=true`.

`backup list` shows each archive's time in this machine's zone (`2026-11-17 10:11 +07:00`); the file
**name** stays UTC, so the two differ by the host's offset.

## What an archive holds

Pick whole workspaces, or single pieces of one:

| id | what |
| --- | --- |
| `global:settings`, `global:secrets`, `global:tls` | panel-wide settings; account and API-token hashes, plus server and job secret environment values; the TLS pair |
| `workspace:<id>:settings` · `:servers` · `:jobs` · `:secrets` | a workspace's settings, its `servers.config.json`, its `jobs.config.json`, its secrets (notification and DDNS credentials, secret environment) |
| `workspace:<id>:secrets:<name>` | one secret on its own; `:serverEnv` is every server's [secret environment](./SERVERS.md#secret-environment) |
| `workspace:<id>:data:<path>` | one declared data directory |

A workspace with no `jobs.config.json` has no jobs entry, and a restore never writes an empty one.

A data directory is anything an entry declares in `dataEnvs` or `backupPaths`:

- Generated directories inside it (`node_modules`, `dist`, `.next`, caches) are skipped unless the entry
  sets `backupIgnoreGenerated: false`.
- A symlink leading **outside** a declared path is not followed — declare its target instead. A
  declared path that is *itself* a symlink (`data -> /mnt/disk/data`) captures, and restores into, its
  target.
- Permission bits travel (`0600` stays `0600`).
- A declared path holding no files (a mount that was not up) is still archived, with a warning.

## Automatic backups

A schedule writes one archive every N hours, named `auto-…`, with its own retention; `Keep` bounds the
archives you take by hand, which a scheduled pass never prunes. Only archives the panel wrote are ever
pruned, and age is read from the name, not the file date. A scheduled pass is skipped while a restore
runs. When the schedule starts failing, and when it works again, your
[notification destinations](./NOTIFICATIONS.md#panel-wide-alerts) get one message.

| Mode | Carries | CLI spelling |
| --- | --- | --- |
| **Everything** *(default)* | every workspace, plus `includePaths` — including workspaces added later | `--all` |
| **Only these** | only what you tick | `--include <ids>` |
| **Everything except** | everything but what you tick, including workspaces added later | `--all --exclude <ids>` |

### Encrypted automatic backups

Store a **backup password** beside the schedule in Global settings → Backups, then switch on **Encrypt
automatic backups**. Over the API: `PUT /api/settings/backup-password` with `{ "password": "…" }`, then
`PATCH /api/settings` with `{ "backups": { "schedule": { "encrypt": true } } }`.

> **Keep the password somewhere other than this machine**, such as a password manager. The panel never
> shows it again, and losing the machine loses its copy too: without yours, the archives stay shut.

- It lives in `.hh/.control-secrets.json` (`0600`), and every view says only whether one is set.
- **No archive ever carries it**, encrypted or not: a plain archive holding it would open all the
  others, and inside an encrypted one it is no use. After moving to a new machine, set it again.
- With encryption on and no password stored, the automatic backup **fails and says so** on the page. It
  never falls back to a plain archive. Clearing a password that is in use is refused.
- Changing it affects new archives only. Older ones still open with the password they were written with.
- An account limited to some workspaces can change none of this, as it cannot reach archives at all.

Manual backups keep asking for their own password.

## A copy off the machine

Each finished archive, automatic or manual, can be handed to a program that sends it elsewhere. An
unencrypted archive is refused unless you allow it.

## Restoring

Start a **blank** home-hosted anywhere, upload the archive, restore. Workspaces the target has never
seen are created, data lands where *this* machine's config says, and `autostart` entries come up.

- **Paths match by declaration**: `{projectDir}`, `{dataRoot}` and `{home}` follow the restoring panel;
  a literal absolute path stays that path.
- **A restore never writes where no config declares**, and never across workspaces.
- **Older archives are upgraded** through the same migrations `home-hosted migrate` runs; an archive
  from a *newer* release is refused.
- **A replaced `jobs.config.json` is kept as `.bak`** beside the new one. Servers and settings are
  replaced in place.
- **Secrets merge by field** — restoring the Telegram token leaves DDNS credentials alone, and an
  excluded secret keeps its local copy.
- **Account and API-token hashes are secrets too**: restoring them reinstates the old machine's
  credentials. Leave `global:secrets` unticked, or rotate afterwards (`home-hosted account secret <id>`).
- **The plaintext first-run secret is never archived**, only its hash. It still signs in, but `up`
  and `status` say "the first-run secret is in use but no longer recorded" until you run
  `home-hosted account reset`.
- **DDNS credentials are sealed under `HHOSTED_DDNS_SECRET`**, which is not in the archive. Use the
  same value on the new host, or re-enter them.

### What comes back

| | Restored | Still yours to do |
| --- | --- | --- |
| Panel settings, workspaces, servers, defaults | ✅ | restart the panel if the listener or TLS changed (the plan says so) |
| Jobs — schedules, commands, `secretEnv` names | ✅ | secret **values** come back with the workspace's secrets; schedules fire from the next matching time |
| Declared data directories | ✅ | see [Databases](#databases) |
| Notification and DDNS config | ✅ | DDNS credentials need the same `HHOSTED_DDNS_SECRET` |
| Accounts and API tokens | per secret | leave unticked, or rotate |
| Reverse-proxy routes | ✅ | certificates are reissued; re-upload a `manual` pair |
| Reverse-proxy engine | ❌ | reinstall it from Global settings → Reverse proxy |
| Logs, crash history, nanny state | ❌ | they describe the old box |
| An entry's `envFile` | ❌ | copy it, declare its directory in `backupPaths`, or move it to `secretEnv` |
| The panel's own environment (`HHOSTED_*`, `${ENV}` values) | ❌ | set them on the new host |

## Worked example

[`demo/blank-host-restore.sh`](./demo/blank-host-restore.sh) runs the whole move against real panels in
throwaway directories (it needs Docker): a MongoDB-backed entry on host A is archived with
`backup create --all --exclude global:secrets --confirm`, restored onto a blank host B with
`backup restore --from <archive> --all --confirm`, and the data is read back.

```bash
docs/demo/blank-host-restore.sh   # cleans up after itself; touches nothing of yours
```

## Databases

Data directories are copied file by file while servers keep running. That is fine for most app data,
but **not a consistent snapshot of a live database** — SQLite mid-transaction or a Postgres data
directory can be captured torn. Stop that entry around the backup, or declare `dump`/`load` hooks so
the engine writes the backup itself ([SERVERS.md](./SERVERS.md#dumping-a-database-for-backups)).

A restore has the mirror-image hazard: data replaced under a **running** server. The plan names those
entries (`Data was replaced under a running server` in the panel, `! worker is running — …; restart
it` from the CLI); stop them before applying, or restart them after.
