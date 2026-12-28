# Compatibility and migrations

What may not break silently, and how a config from another release is handled. Configs must always survive; UIs within reason.

## Configs

- **A config written by an older release loads in a newer one.** Add fields with defaults; never
  repurpose or remove one.
- **Give a field no default when "absent" must stay different from chosen**, as in the backup schedule's `scope`.
- **An unrecognized key is dropped from the resolved config, kept on disk, and listed in a startup
  warning.** It never fails the group it sits in, on a read or a write.
- **Anything else wrong stops the panel**: `up` exits 1, naming the problem, on an unparseable file,
  an invalid value, a duplicate id, a newer `meta.schema`, or a pending migration. A panel already
  running keeps its config and only reports the error.
- **Every write stamps `meta` (`{ writtenBy, schema }`).** An unstamped file reads as the oldest
  schema (`UNSTAMPED_SCHEMA`).
- **An unparseable secrets file is refused**, never read as a first boot, which would replace every credential.

## The UI and the API

- **Routes, response fields and SSE frames are additive**: keep the old one and add the new one. A new
  response field is optional (the rule is in [AGENTS.md](../AGENTS.md#rules)), and a response enum is
  open (`x-extensible-enum`).
- **A field that leaves the frame for its own route stays optional in the schema**, and each UI's `ui.json` is bumped.
  A UI refetches such a route after a create or delete: the frame no longer changes with it.

## The metrics scrape

`/api/metrics` series names have no compatible rename: a rename is a **minor** with the migration in
the release notes and [API.md](../docs/API.md#metrics). Every series is a `gauge`; a reset the series cannot express goes in
its HELP.

## Migrations

- They ship in the package (`src/config/migrations.ts`): ordered, idempotent, one line of description
  each. Never fetch one remotely.
- `home-hosted migrate` prints the plan, keeps a `.bak` beside each file it rewrites (restamps
  included), refuses a config it cannot read, and asks once before a **schema step** (`--yes`,
  `HHOSTED_MIGRATE=allow`, or a person at a terminal); a restamp needs no consent. `--dry-run` writes
  nothing.
- A 0.6.x (pre-workspace) `HHOSTED_HOME` is refused, not relocated (`src/config/layout.ts`).
- Covered by the tests in `test/config/` and `test/cli/migrate.test.ts`.

## Breaking changes

Allowed when nothing compatible can be done, but **never silent**: say so in the final answer and in
the commit with a `BREAKING CHANGE:` footer naming the migration, and add an
[UPGRADING.md](UPGRADING.md) entry. The version channel is in [RELEASING.md](RELEASING.md#which-version-to-dispatch).
