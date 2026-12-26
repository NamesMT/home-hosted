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
home-hosted backup test <name>                        # would it all come back? changes nothing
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
| `global:settings`, `global:secrets`, `global:tls` | panel-wide settings; account secret hashes, plus server and job secret environment values; the TLS pair |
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

Store a **backup password** beside the schedule in Global settings → Backups, or with
`home-hosted backup password` (`--unset` forgets it), then switch on **Encrypt automatic backups**. Over
the API: `PUT /api/settings/backup-password` with `{ "password": "…" }`, then `PATCH /api/settings` with `{ "backups": { "schedule": { "encrypt": true } } }`.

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

Archives on the machine they protect are lost with it. The panel can hand each finished archive,
automatic or manual, to a program you already use (rclone, scp, restic), and then check the copy.

Set it in Global settings → Backups → **Copy each archive off this machine**, or over the API. An array
in a `PATCH` replaces the whole array; every other key you leave out stays as it is.

```jsonc
// PATCH /api/settings
{
  "backups": {
    "offsite": {
      "enabled": true,
      "command": "rclone",
      "args": ["copyto", "{archive}", "offsite:backups/{name}"],
      "timeoutMs": 3600000, // default 1 hour, up to 1 day
      "allowUnencrypted": false, // the default
      "verify": { // optional
        "command": "rclone",
        "args": ["hashsum", "sha256", "offsite:backups/{name}", "--download"],
        "expectSha256": true
      }
    }
  }
}
```

- `{archive}` is the archive's full path and `{name}` its file name. The copy arguments must contain
  `{archive}`.
- **There is no shell**: one argument per line (or array item), with no quotes, `~`, `$VAR`, pipes or `&&`.
- **An unencrypted archive is refused** unless you allow it, because it can hold secrets.
  [Encrypt automatic backups](#encrypted-automatic-backups) instead, unless the tool encrypts by itself.
- **Keep credentials in the tool's own config**, never in the arguments: those are stored in
  `settings.json` and visible in the process list. The tool must also work with nobody there to answer.
- One copy runs at a time. If a newer archive is ready before a waiting one starts, the newer one goes
  and the older is marked skipped; a copy you asked for keeps its place. Retention leaves an archive alone until its copy ends.
- **A failed copy never touches the local archive**, and is not retried; the next archive is sent as
  usual. Send one again with its **Copy off-site** button, or `home-hosted backup copy <name>`.
- The panel never deletes anything at the second place, so set retention there yourself.
- Only an account that can change panel settings and is not limited to some workspaces may set this
  ([SECURITY.md](./SECURITY.md#the-off-site-backup-command)).

### Checking the copy

Without a check, "copied" means only that the program exited 0. The check program runs after each copy:
any other exit code fails it, and with `expectSha256` its output must also contain the archive's
SHA-256. That proves the bytes arrived when the program reads them back from the second place.

The last result, its time and the reason are on the Backups page, in `GET /api/settings`
(`backups.copies`), and under each archive in `backup list` (`copy` in `--json`):

| Status | Meaning |
| --- | --- |
| `copied` | the program exited 0; no check is set |
| `verified` | the check passed too |
| `failed` | the program or the check failed, timed out, or the panel stopped before the copy ended (the newest scheduled archive is sent again when it starts) |
| `refused` | the archive is not encrypted, and unencrypted copies are not allowed |
| `skipped` | a newer archive was ready before its turn |
| `running` | in progress |

`copies.failing` stays from the first automatic copy that fails or is refused until the next that works.

### rclone

Any cloud rclone knows. Run `rclone config` first **as the user the panel runs as**, then use the
example above. `--download` reads the file back and hashes it here; leave it out if the remote stores
SHA-256 itself, to save the traffic.

```bash
rclone lsf offsite:backups                                             # what is there
rclone copyto offsite:backups/auto-….zip ./auto-….zip                  # fetch one
home-hosted backup restore --from ./auto-….zip --all --confirm
```

### scp

Needs key authentication, a host key already accepted, and the target directory in place.
`BatchMode=yes` makes it fail instead of waiting for a password.

```json
{
  "backups": {
    "offsite": {
      "enabled": true,
      "command": "scp",
      "args": ["-o", "BatchMode=yes", "{archive}", "me@nas.lan:backups/{name}"],
      "verify": {
        "command": "ssh",
        "args": ["-o", "BatchMode=yes", "me@nas.lan", "sha256sum backups/{name}"],
        "expectSha256": true
      }
    }
  }
}
```

On a macOS target, use `shasum -a 256 backups/{name}`.

```bash
scp me@nas.lan:backups/auto-….zip .
home-hosted backup restore --from ./auto-….zip --all --confirm
```

### restic

restic encrypts what it stores, so allowing unencrypted archives is reasonable here, and lets it
deduplicate more. Keep a copy of **its** password elsewhere too. Create the repository first:
`restic -r /mnt/nas/hh --password-file /home/me/.restic-pw init`.

```json
{
  "backups": {
    "offsite": {
      "enabled": true,
      "allowUnencrypted": true,
      "command": "restic",
      "args": ["-r", "/mnt/nas/hh", "--password-file", "/home/me/.restic-pw", "backup", "--tag", "home-hosted", "{archive}"],
      "verify": {
        "command": "restic",
        "args": ["-r", "/mnt/nas/hh", "--password-file", "/home/me/.restic-pw", "dump", "--path", "{archive}", "latest", "{archive}"]
      }
    }
  }
}
```

The check reads the archive back out of the repository. restic verifies what it reads, so its exit code
is enough; leave `expectSha256` off, as `dump` prints the file and not a hash.

```bash
restic -r /mnt/nas/hh --password-file ~/.restic-pw snapshots --tag home-hosted
restic -r /mnt/nas/hh --password-file ~/.restic-pw restore <snapshot-id> --target ./back
home-hosted backup restore --from ./back/…/auto-….zip --all --confirm      # under its original path

# Every archive has its own path, so group by tag when thinning them out:
restic -r /mnt/nas/hh --password-file ~/.restic-pw forget --tag home-hosted --group-by host,tags --keep-last 30 --prune
```

### Restoring from the copy

Fetch the archive as above, then `backup restore --from <file>`, or upload it on the Backups page. An
encrypted one asks for the password you kept elsewhere. Try it once before you need it.

The restored settings include the off-site command, so the new machine copies to the **same place**
once the tool is set up there. Set the backup password again too: no archive carries it. Restoring settings
from before you switched encryption on switches it off; the restore plan says so.

### On Windows

- Name a real program: `rclone`, `restic` or `scp` found on the panel's `PATH`, or a full path such as
  `C:\\Tools\\rclone.exe` in JSON (single backslashes on the page). A `.cmd` or `.bat` file is refused,
  because it would run through `cmd.exe`; for a script, use `powershell.exe` with `-NoProfile`, `-File`,
  the script's path, `{archive}`.
- `scp` and `ssh` come with the OpenSSH Client feature, in `C:\Windows\System32\OpenSSH`.
- A panel running as another user, such as a service, does not see your `rclone` config or SSH keys. Point
  at them: `--config` for rclone, `-i` for scp and ssh.
- restic stores Windows paths in its own form, so use `check --read-data-subset=5%` as the check there.
  It tests the repository, not this one archive.

## Restoring

Start a **blank** home-hosted anywhere, upload the archive (up to 256 MB; for a larger one use
`backup restore --from <file>` on the machine), restore. Workspaces the target has never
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
- **Account secret hashes are secrets too**: restoring them reinstates the old machine's
  credentials. Leave `global:secrets` unticked, or rotate afterwards (`home-hosted account secret <id>`).
- **Two restores need a signed-in session over the API**, not a token: the panel's accounts, and settings
  that switch authentication off. The CLI on the machine may do both.
- **The plaintext first-run secret is never archived**, only its hash. It still signs in, but `up`
  and `status` say "the first-run secret is in use but no longer recorded" until you run
  `home-hosted account reset`.
- **DDNS credentials are sealed under `HHOSTED_DDNS_SECRET`**, which is not in the archive. Use the
  same value on the new host, or re-enter them.

### One server only

```bash
home-hosted backup restore <name> --server gitea             # shows the plan, then asks
home-hosted backup restore <name> --server gitea -w media    # when two workspaces have that id
```

Brings back that server's entry, its secret values and its data (and stages its database dump). Every other
server's entry and secrets, the settings and the accounts stay as they are. A folder it shares with another
server is replaced for both, and the plan names the others. A server you removed is added again, with its
[push webhook](./SERVERS.md#deploying-on-a-push); a workspace that is gone is created with only this server.
On a machine with other paths, `backupPaths` are matched by the end of their path; one that fits nothing for
certain is listed as not restored. To keep one part as it is now, take its id from the plan:
`--exclude workspace:default:server:gitea` restores the data under today's config.

Stop the server first, as the plan says when it is running. In the UI: **Restore → What to restore**. Over HTTP:
`"server": { "workspaceId": "default", "id": "gitea" }` in the body of `POST /api/backups/restore`.

### Testing an archive

`home-hosted backup test <name>` (or `--from <file>`) restores the archive as a blank machine would, into a
temporary folder beside your archives, and removes it again. It reads and checks every byte, opens the
restored configs the way `up` does, and lists:

- **✗ what would not come back**, with the reason: a damaged file, a config this release cannot read, data no
  config declares, an empty dump. The command then exits 1.
- **Not in this archive**: what this machine has now and the archive does not, because it was left out or
  added since. This alone exits 0.

It needs free disk space for the unpacked archive, runs no `load` hook and starts no server, so whether a
database accepts its dump is still yours to try. `--json` prints the result. Over HTTP:
`POST /api/backups/:name/test` with `{}` or `{ "password": "…" }`.

A real restore checks the same checksums, and refuses a damaged archive before it writes anything.

### What comes back

| | Restored | Still yours to do |
| --- | --- | --- |
| Panel settings, workspaces, servers, defaults | ✅ | restart the panel if the listener or TLS changed (the plan says so) |
| Jobs — schedules, commands, `secretEnv` names | ✅ | secret **values** come back with the workspace's secrets; schedules fire from the next matching time |
| Declared data directories | ✅ | see [Databases](#databases) |
| Notification and DDNS config | ✅ | DDNS credentials need the same `HHOSTED_DDNS_SECRET` |
| Accounts | per secret | leave unticked, or rotate |
| Reverse-proxy routes | ✅ | certificates are reissued; re-upload a `manual` pair |
| Reverse-proxy engine | ❌ | reinstall it from the Reverse Proxy page |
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
