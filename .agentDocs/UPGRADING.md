# Upgrading

What a person must **do** when upgrading, one `## <version>` section per release.
`scripts/release-notes.mjs` puts the sections since the last breaking release (0.25.3 starts at 0.25.0),
oldest first, above the changelog in the GitHub release body. One bold sentence per action, at most one line of detail; a
release with nothing to act on has no section. Panels show the bold sentences as plain text in their
update notice ([RELEASING.md](RELEASING.md#upgrade-notes)), so each must stand alone.

## 0.30.0

**Give an account limited to certain servers their whole list if it reads logs.** The limit now covers logs, error output and usage
history too, and such an account reads no job logs.

**Before downgrading, know that older releases open every route guarded by a sign-in or a network list.** They do not
know the rule and ignore it, and they read an account that has only the `apps` scope as one with `read`.

## 0.29.0

**In a script, clear a proxy route's path with `proxy edit <id> --path /`.** `--path ""` is now refused, because an
unset variable widened the route to its whole host. `proxy on --email ""` is refused too.

**Expect a message when an account, a sign-in setting or a proxy route changes; switch off `onAccess` where you do not want it.**
The first use of each account from another machine's network after the upgrade is announced once too.

**Before downgrading, know that older releases ignore two-step sign-in: the secret alone then signs in.**
It can also drop the setting from the file, so check it in Global settings → Authentication after upgrading again.

**When you restore a backup on a machine with other paths, read the plan for folders it leaves out.**
A folder is now matched by its name, no longer by its place in the list, and one that fits nowhere is reported as not restored.

**Use an account with `admin` to install a UI from the panel.** `config` is no longer enough, since a UI runs with the rights of whoever opens it.

## 0.28.0

**If a deploy step needs a secret that its server declares in `secretEnv`, add the name to `deploy.secretEnv`.**
Steps no longer get those values, so a private `pnpm install` or a migration fails until you do:
`home-hosted edit <id> --set 'deploy.secretEnv=["NPM_TOKEN"]'`. The deploy log names what was withheld. `envFile` still reaches the steps.

**A script that runs `home-hosted deploy` now waits until the server is healthy and exits 1 if it is not.**
Pass `--no-wait` to return once the restart was started. A refused restart exits 1 either way; it used to exit 0.

**Run `home-hosted down` before `home-hosted service install`: it is now refused while the panel is running.**
It used to write a service that could not start beside that panel and was retried every few seconds.

**After each update of the proxy engine on Linux, run its `setcap` command again if it uses ports 80 and 443.**
The permission belongs to the replaced file. This was always so; the panel now says it.

## 0.27.0

**In a script that reads why the API refused a request, match on `code` and `detail[].path`, not on the text.**
The wording changed: it no longer repeats the refused value, as in `port must be at most 65535 (was 99999)`.

## 0.26.0

**Add `--scope read,logs,lifecycle` to any script that runs `account shared --create`, to keep what it granted
before.** The default now includes `config`, which runs any command as you, and `proxy`. Existing accounts do not change.

## 0.25.0

**Set your own secret for any account that still has its first-run one.** Older panels wrote that secret in plain text
into every backup, off-site copies included.

**Switch off "Scheduled backup failed" and "Certificate expiring" in a workspace whose destinations
should not hear about them.** Both are new, go to every workspace, and are on for existing destinations,
"Own settings" ones included.

**Change any secret that a server's arguments take from a variable, such as `--token ${TOKEN}`.** Older panels
wrote the filled-in arguments to `history.json` and showed them in the server's activity. The upgrade blanks
those entries, but a copy may be in a backup.

**Before downgrading below 0.25, switch the encryption of automatic backups off and forget the backup
password.** An older release writes plain archives, with the password for the encrypted ones inside.

**Use an account with no workspace limit for the backup policy and the temperature command.** A limited one with
`config` is now refused both with `403 TOKEN_SCOPE`.

**Replace `home-hosted token` with `account`: the command is gone.** Use `account create <id> --scope <scopes>`,
`account ls` and `account revoke <id>`. A `token create` token that answers `401` never worked beside an account.

**After upgrading straight from before 0.15, revoke `default-token` if you do not want that API token.** It is the
old token called `default`, which releases from 0.15 on dropped when a password was set.

## 0.24.9

**Before downgrading below 0.24.9, stop the proxy and run `home-hosted down --with-persistent`.**
Older panels can mistake idle nannies for stopped services. Upgrading needs no manual step.

## 0.24.0

**Before downgrading below 0.24, revoke any account granted `logs` or `servers`.** An older release
reads `logs` as `read` and ignores a `servers` limit, so the account would keep working with more access
than it was given. Re-create it once you are back on a release that understands the grant.

**Explicit empty `--scope` is now refused by `mcp`, `account create` and `account edit`.**
It used to expose every tool or create an all-scopes account; on edit it was ignored. Pass
`--scope read` (or the scopes you mean). Omit the flag only for the documented default.

## 0.22.0

**Use `home-hosted skills uninstall`, not `skills --uninstall`,** and read `skills --json` by its new `change` values (`install`, `update`, `current`, `newer`). `skills` now also writes `~/.claude/skills`; run it once if Claude Code should find the panel.

## 0.20.0

**Run `home-hosted migrate`.** Jobs move from `servers.config.json` to `jobs.config.json` ([JOBS.md](../docs/JOBS.md)); a servers file that still declares a job is refused.

**Re-check any cron job whose day-of-month or day-of-week field starts with `*`.** `0 0 */10 * *` had been firing daily and now fires on the 1st, 11th, 21st and 31st; a job in the autumn clock change no longer fires twice.

**Jobs: `timeoutMs` is now `timeoutSeconds`, and running one no longer waits.** `migrate` renames the field (rounded up; an old file is also read as is). `POST /api/jobs/:id/run` answers `202 { runId }` at once (add `?wait=true` to wait up to 30 s); follow the run in the state frame's `jobs` slice or `GET /api/jobs/:id/runs/:runId`. A job that has never run is no longer caught up at start, so the first start of 0.20 does not fire every job.

**Replace `set-password` with `home-hosted account secret <id>` and `set-token` with `account create`.** Existing credentials migrate on first read; send a token as `Authorization: Bearer <id>:<secret>`, and `POST /api/auth/login` takes `{ id, secret }`.

Replace the first-run secret before enabling network access.

**Replace a hand-written systemd unit with `home-hosted service install`.** Run `systemctl --user disable --now home-hosted` first.

**Set `upstreamSkipVerify: true` on a route whose https upstream has an untrusted certificate, and move any upstream path (`https://host/sub`) into the route's own `path`.**

**Name the DNS-01 account on a route whose hostname is outside its zones**, or add the zone to the account; otherwise the route falls back to HTTP-01.

**Delete `engine.json` if you replaced the Caddy binary by hand.**

**Pass `--yes` or `HHOSTED_MIGRATE=allow` to a non-interactive `migrate`.**

**Move a script's `backup … --password <text>` to `HHOSTED_BACKUP_PASSWORD`.** `--password` still works but warns; it shows in shell history and `ps`.

**Quote a multi-word `token create --name`, and drop flags a CLI subcommand does not take.** `account`/`token`/`import` now refuse what they used to ignore (`token ls --name`, `import compose --env`); `--json` output is pretty-printed everywhere.

**Keep a new workspace id to 40 characters and not a Windows device name** (`con`, `nul`, `com1`, …); existing ids still load.

**Send query flags as `0`, `1`, `true` or `false`, and counts inside their range** (`?tail=` 50–5000, `?limit=` 1–100000); anything else is a `400 INVALID_INPUT`.

**Match a lifecycle refusal on its `code`** (`SERVER_DISABLED`, `SERVER_BUSY`, `PORT_IN_USE`, `DEPENDENCY_FAILED`, else `ACTION_FAILED`), and "no such backup" on `BACKUP_NOT_FOUND` instead of `UNKNOWN_BACKUP`.

**Regenerate a client generated from the OpenAPI document** if you want the new `$ref`s and stream schemas; the old one still works.

**Put `index.html` at the root of a hand-copied `.ui`**; a missing file is now a `404`.

**Drop the `@types/node` workaround from a browser project using `home-hosted/client`.**

**Delete the shared WSL temperature helper yourself after `setup-temp --clear`** if no other home uses it.

**Match a throttled sign-in on `LOGIN_THROTTLED`** (still `429` with `Retry-After`; it was `LOGIN_FAILED`), and send `currentSecret` with every `POST /api/auth/accounts/me/secret` — a missing one is `400 INVALID_INPUT`, not `CURRENT_PASSWORD_REQUIRED`.

**Expect `201` from `POST /api/backups`**, like every other create (it was `200`; the body is unchanged).

**Read `applyError` on a `PATCH /api/proxy` or `POST /api/proxy/engine` answer**: a change that saved but the engine did not apply is now `200` with `applyError`, not an error status.
