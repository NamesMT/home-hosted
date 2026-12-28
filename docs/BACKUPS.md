# Backups

One `.zip` holds the panel and the workspaces you pick (settings, servers, **jobs**, secrets, declared data) and restores
them on this machine or a blank one. Use **Global settings → Backups**, or the CLI, with the panel up or **stopped**:

```bash
home-hosted backup list
home-hosted backup create --all --confirm
home-hosted backup create --all --exclude global:secrets --confirm
home-hosted backup create --all --encrypt --confirm   # asks for an archive password, without echo
home-hosted backup restore <name> --all --confirm
home-hosted backup restore --from /media/usb/x.zip --all --confirm
home-hosted backup test <name>                        # would it all come back? changes nothing
```

- **Without `--confirm`** `create` and `restore` only plan: they ask at a terminal, and exit 1 without one (cron, CI).
  `--json` without `--confirm` prints the plan.
- **Over HTTP**, `POST /api/backups` creates at once; a restore only plans unless `?confirm=true`.
- **An encrypted archive's password** comes from `HHOSTED_BACKUP_PASSWORD` or a prompt. `--password <text>` works but stays
  in shell history and the process list.
- `backup list` shows local time and how each off-site copy went. File names are UTC.
- With the panel stopped, `create` and `copy` wait for the off-site copy to end.

## What an archive holds

Pick whole workspaces, or single pieces:

| id | what |
| --- | --- |
| `global:settings`, `global:secrets`, `global:tls` | panel-wide settings; account secret hashes, plus server and job secret environment values; the TLS pair |
| `workspace:<id>:settings` · `:servers` · `:jobs` · `:secrets` | a workspace's settings, its `servers.config.json`, its `jobs.config.json`, its secrets (notification and DDNS credentials, secret environment) |
| `workspace:<id>:secrets:<name>` | one secret on its own; `:serverEnv` is every server's [secret environment](./SERVERS.md#secret-environment) |
| `workspace:<id>:data:<path>` | one declared data directory |

Data directories are what entries declare in `dataEnvs` or `backupPaths`:

- `node_modules`, `dist`, `.next` and caches inside are skipped unless the entry sets `backupIgnoreGenerated: false`.
- A symlink leading **outside** a declared path is not followed: declare its target. A declared path that is itself a
  symlink captures, and restores into, its target.
- Permission bits are kept. A path that holds no files is archived with a warning.

## Automatic backups

A schedule writes one `auto-…` archive every N hours, with its own retention. `Keep` bounds the ones you take by hand. Only
archives the panel wrote are pruned, by the date in their name. A pass is skipped while a restore runs. You are
[told](./NOTIFICATIONS.md#panel-wide-alerts) when the schedule starts failing and when it works again.

| Mode | Carries | CLI spelling |
| --- | --- | --- |
| **Everything** *(default)* | every workspace, later ones too, plus `includePaths` | `--all` |
| **Only these** | only what you tick | `--include <ids>` |
| **Everything except** | everything but what you tick, later workspaces too | `--all --exclude <ids>` |

### Encrypted automatic backups

1. Store a **backup password**: beside the schedule, with `home-hosted backup password` (`--unset` forgets it), or
   `PUT /api/settings/backup-password` with `{ "password": "…" }`.
2. Switch on **Encrypt automatic backups**, or `PATCH /api/settings` with
   `{ "backups": { "schedule": { "encrypt": true } } }`.

> **Keep the password somewhere other than this machine.** The panel never shows it again, and no archive carries it.
> Without it the archives cannot be opened. After moving to a new machine, set it again.

- It is in `.hh/.control-secrets.json` (`0600`).
- With encryption on and no password, the automatic backup **fails and says so**. A password in use cannot be cleared.
- A new password applies to new archives only.
- An account limited to some workspaces can change none of this.
- Backups you take by hand ask for their own password.

## A copy off the machine

The panel can hand each finished archive to a program you already use (rclone, scp, restic), then check the copy. Set it in
**Global settings → Backups → Copy each archive off this machine**, or over the API:

```jsonc
// PATCH /api/settings. An array replaces the whole array; keys you leave out stay.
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

- `{archive}` is the archive's full path, `{name}` its file name. The copy arguments must contain `{archive}`.
- **There is no shell**: one argument per line (or array item), with no quotes, `~`, `$VAR`, pipes or `&&`.
- **An unencrypted archive is refused** unless you allow it. [Encrypt automatic backups](#encrypted-automatic-backups), or
  allow it when the tool encrypts by itself.
- **Keep credentials in the tool's own config.** Arguments are stored in `settings.json` and visible in the process list.
  The tool must work without asking anything.
- **A failed copy never touches the local archive and is not retried.** Send one again with **Copy off-site** or
  `home-hosted backup copy <name>`.
- One copy runs at a time. A newer archive replaces one still waiting, which is marked skipped, unless you asked for it.
- The panel never deletes anything at the second place: set retention there.
- Setting this needs an account that can change panel settings and has no workspace limit
  ([SECURITY.md](./SECURITY.md#the-off-site-backup-command)).

### Checking the copy

Without a check, "copied" only means that the program exited 0. The check program must exit 0 too, and with `expectSha256`
its output must contain the archive's SHA-256. Use a program that reads the file back from the second place.

The last result is on the Backups page, in `GET /api/settings` (`backups.copies`) and in `backup list`:

| Status | Meaning |
| --- | --- |
| `copied` | the program exited 0; no check is set |
| `verified` | the check passed too |
| `failed` | the program or the check failed, timed out, or the panel stopped first (the newest scheduled archive is sent again when it starts) |
| `refused` | the archive is not encrypted, and unencrypted copies are not allowed |
| `skipped` | a newer archive was ready before its turn |
| `running` | in progress |

`copies.failing` stays from the first automatic copy that fails or is refused until the next that works.

### rclone

Run `rclone config` first **as the user the panel runs as**, then use the example above. `--download` reads the file back
and hashes it here; leave it out if the remote stores SHA-256.

```bash
rclone lsf offsite:backups                                             # what is there
rclone copyto offsite:backups/auto-….zip ./auto-….zip                  # fetch one
home-hosted backup restore --from ./auto-….zip --all --confirm
```

### scp

Needs key authentication, an accepted host key and an existing target directory.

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

Create the repository first: `restic -r /mnt/nas/hh --password-file /home/me/.restic-pw init`. restic encrypts what it
stores, so allow unencrypted archives here. Keep a copy of **its** password elsewhere too.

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

Leave `expectSha256` off: `dump` prints the file, and restic verifies what it reads.

```bash
restic -r /mnt/nas/hh --password-file ~/.restic-pw snapshots --tag home-hosted
restic -r /mnt/nas/hh --password-file ~/.restic-pw restore <snapshot-id> --target ./back
home-hosted backup restore --from ./back/…/auto-….zip --all --confirm      # under its original path

# Every archive has its own path, so group by tag when thinning them out:
restic -r /mnt/nas/hh --password-file ~/.restic-pw forget --tag home-hosted --group-by host,tags --keep-last 30 --prune
```

### Restoring from the copy

Fetch the archive as above, then `backup restore --from <file>`, or upload it on the Backups page. Try it once before you
need it.

- The restored settings include the off-site command, so the new machine copies to the **same place**.
- Set the backup password again.
- Settings from before you switched encryption on switch it off; the plan says so.

### On Windows

- Name a real program: `rclone`, `restic` or `scp` on the panel's `PATH`, or a full path such as `C:\\Tools\\rclone.exe` in
  JSON (single backslashes on the page). A `.cmd` or `.bat` file is refused. For a script, use `powershell.exe` with
  `-NoProfile`, `-File`, the script's path, `{archive}`.
- `scp` and `ssh` come with the OpenSSH Client feature, in `C:\Windows\System32\OpenSSH`.
- A panel running as another user, such as a service, does not see your `rclone` config or SSH keys: pass `--config` to
  rclone, `-i` to scp and ssh.
- For restic use `check --read-data-subset=5%` as the check. It tests the repository, not this one archive.

## Restoring

On a **blank** home-hosted, upload the archive (up to 256 MB; larger with `backup restore --from <file>`) and restore.
Missing workspaces are created, data goes where this machine's config says, and `autostart` entries start.

- **Stop servers whose data is replaced**, or restart them after. The plan names them.
- **Paths:** `{projectDir}`, `{dataRoot}` and `{home}` follow the restoring panel. An absolute path stays that path. Nothing
  is written where no config declares it, or across workspaces.
- **Older archives are upgraded**; one from a newer release is refused. A damaged one is refused before anything is written.
- **Secrets merge by field**: one that is not in the archive keeps its local value.
- **Account secrets are restored too**, so the old machine's credentials work again. Leave `global:secrets` out, or change
  them after (`home-hosted account secret <id>`).
- **Over the API**, restoring accounts, or settings that switch authentication off, needs a signed-in session, not a token.
- **The first-run secret** still signs in, but can no longer be shown. Run `home-hosted account reset`.
- **DDNS credentials** need the same `HHOSTED_DDNS_SECRET`, or have to be entered again.
- A replaced `jobs.config.json` is kept as `.bak`. Servers and settings are replaced in place.

### One server only

```bash
home-hosted backup restore <name> --server gitea             # shows the plan, then asks
home-hosted backup restore <name> --server gitea -w media    # when two workspaces have that id
```

Also **Restore → What to restore** in the UI, or `"server": { "workspaceId": "default", "id": "gitea" }` in the body of
`POST /api/backups/restore`. **Stop the server first.**

- It restores that server's entry, secret values, data and database dump, and leaves every other server's entry and secrets,
  the settings and the accounts alone.
- A folder it shares with another server is replaced for both; the plan names them.
- A server you removed is added again, with its [push webhook](./SERVERS.md#deploying-on-a-push). A missing workspace is
  created with only this server.
- On a machine with other paths, `backupPaths` are matched by the end of their path. One without a certain match is listed
  as not restored.
- To keep a part as it is now, exclude its id from the plan: `--exclude workspace:default:server:gitea` restores the data
  under today's config.

### Testing an archive

`home-hosted backup test <name>` (or `--from <file>`) restores into a temporary folder as a blank machine would, checks every
byte, and removes it again. It lists:

- **✗ what would not come back**, with the reason. The command then exits 1.
- **Not in this archive**: what this machine has now and the archive does not. This alone exits 0.

It needs free disk space for the unpacked archive. It runs no `load` hook and starts no server, so it does not prove that a
database accepts its dump. `--json` prints the result. Over HTTP: `POST /api/backups/:name/test` with `{}` or
`{ "password": "…" }`.

### What comes back

| | Restored | Still yours to do |
| --- | --- | --- |
| Panel settings, workspaces, servers, defaults | ✅ | restart the panel if the listener or TLS changed (the plan says so) |
| Jobs: schedules, commands, `secretEnv` names | ✅ | their secret **values** come with the workspace's secrets |
| Declared data directories | ✅ | see [Databases](#databases) |
| Notification and DDNS config | ✅ | the same `HHOSTED_DDNS_SECRET` |
| Accounts | per secret | leave out, or change the secrets |
| Reverse-proxy routes | ✅ | certificates are issued again; upload a `manual` pair again |
| Reverse-proxy engine | ❌ | install it from the Reverse Proxy page |
| Logs, crash history, nanny state | ❌ | |
| An entry's `envFile` | ❌ | copy it, put its directory in `backupPaths`, or move it to `secretEnv` |
| The panel's own environment (`HHOSTED_*`, `${ENV}` values) | ❌ | set them on the new host |

## Worked example

[`demo/blank-host-restore.sh`](./demo/blank-host-restore.sh) moves a MongoDB-backed server between two real panels in
throwaway directories. It needs Docker and cleans up after itself.

```bash
docs/demo/blank-host-restore.sh
```

## Databases

Data is copied file by file while servers run, so **a live database can be captured torn**. Stop that entry around the
backup, or declare [`dump` and `load` hooks](./SERVERS.md#dumping-a-database-for-backups).
