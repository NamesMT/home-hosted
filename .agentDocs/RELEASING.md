# Releasing

How a release is cut and which version to dispatch. `ui.json` versioning is in
[ARCHITECTURE.md](ARCHITECTURE.md#ui-versioning); compatibility rules in [COMPATIBILITY.md](COMPATIBILITY.md).

```sh
gh workflow run release.yml -f version=<version>     # -f dry-run=true to rehearse
```

`release.yml` checks the requested version and runs Linux lint, type checks and the full suite with
coverage alongside the macOS and Windows suites (`cross-platform.yml`) at the same commit.
Once all three platforms pass, the release job builds the CLI and every UI zip, then runs the
stock browser walk (`pnpm run smoke`). Changelogen writes the changelog and bumps `package.json`.
The workflow tags `v<version>`, validates the notes, pushes the commit and tag together, creates
the GitHub release with the UI zips attached and publishes to npm through trusted publishing (OIDC,
no token). A package's first-ever publish is by hand: npm offers trusted publishing only for an
existing package.
`npm publish` exiting 0 is the answer; the registry can take ten minutes to show it, so do not poll.

`-f regenerate-media=true` re-renders `docs/media` (Playwright Chromium) and commits it to `main`
**after** the publish. Off by default; turn it on when the UI moved. Nothing it produces ships.

## Workflows

| workflow | runs on | proves |
| --- | --- | --- |
| `quickcheck.yml` | every push and PR | lint, types, doc links, `pnpm audit --prod`, the build (Linux) |
| `test.yml` | every push and PR; manual dispatch | the tests a push's changes reach; dispatched, the whole suite with coverage |
| `smoke.yml` | every push and PR; by hand | both UIs at two viewports in Chromium, API writes and auth checks in parallel |
| `cross-platform.yml` | the release, or by hand | the suite on macOS and Windows |
| `release.yml` | dispatched with a version | lint, types and the whole suite on Linux, macOS and Windows, the stock browser walk; then tag, release assets, publish |

**Read the platform skip count, not just the tick.** A test that returns early instead of skipping
reports a pass on a platform that never ran it: use `it.runIf`/`it.skipIf` with the condition computed
at **module load**.

## Before you dispatch

1. Every review finding is fixed, or deferred **with the user's agreement**. "Too big for this change"
   is a reason to ask, never to ship.
2. Run the gates:

   ```sh
   pnpm run check            # lint, types, doc links, the suite, coverage floors
   pnpm run build
   pnpm run verify:actions   # boots its own panel: every mutating action, read back from the API
   pnpm run smoke            # built panel + both UIs in Chromium, two viewports
   pnpm run audit:auth       # against a running panel: no write route open, a session reaches it
   ```

3. Check the built binary on a scratch home on an isolated network. A LAN bind must refuse
   to start with the generated first-run secret or with authentication disabled. Set a long,
   unique account secret and enable authentication, then verify the panel starts. The short
   secret warning is advisory.

   ```sh
   HHOSTED_HOME=/tmp/exp node dist/cli.js up --port 6968 --host lan
   ```

4. Walk by hand what the commands cannot: one non-English language (chosen per browser), log out and
   in, a revoked session stops working, `/openapi/spec.json` and `/openapi/ui` load. Say what was not
   reachable (Docker/compose, real ACME issuance, WSL2 temperature).
5. After `pnpm install`, check the release machinery. `node scripts/check-release-version.mjs <version>` exits 0 and prints
   the bump. `node scripts/release-notes.mjs <version>` exits 1 until changelogen has written the
   section in the workflow; that is expected, never hand-write a CHANGELOG entry.

   That same check reads `server.json` too: it fails when the MCP registry entry, `package.json#mcpName`
   and the package's version disagree, so fix them **before** dispatching. The workflow syncs the version
   afterwards (`--sync-mcp`, folded into the release commit) and re-verifies it (`--verify-mcp`). Never
   hand-bump one of the two files; a release that is already tagged has been checked.

## Upgrade notes

The CHANGELOG lists what changed, never what a person must do. Anything someone must act on goes in
[UPGRADING.md](UPGRADING.md) under `## <version>`, and `scripts/release-notes.mjs` lifts the sections
of the released version's breaking line (0.25.3 starts at 0.25.0) into the release body (`test/scripts/release-notes.test.ts`). Write **one
section for the version actually dispatched**, however many migrations the release contains.

Panels with the update check on show the notes for every release they would skip, before anyone upgrades. The workflow runs
`node scripts/upgrade-notes.mjs --write <version>`, which copies the **bold sentence opening each
paragraph** into `package.json#upgradeNotes` (`{ "0.24.0": ["…"] }`) and folds it into the release
commit; npm serves that field with the version's metadata. Never write the field by hand. So, in a section:

- open every action with one bold sentence that stands alone, at most 300 characters. A section without
  one, or with a longer one, fails the release.
- start advice about going back with `**Before downgrading`; it stays out of the field.

`node scripts/upgrade-notes.mjs <version>` prints what panels will show; run it before you dispatch.

## The MCP registry

`server.json` is what the [MCP registry](https://modelcontextprotocol.io/registry) lists: the same package,
started as `home-hosted mcp --scope read,logs` over stdio, so a client that finds us there gets read and
log tools and nothing that changes a server. `package.json#mcpName` must equal `server.json#name`
(`io.github.NamesMT/home-hosted`), and both versions must equal `package.json#version`:
`check-release-version.mjs` enforces all three, before the bump and after it.

Publish **after** npm has the release, from the released tag (the registry only verifies that the
metadata matches a package it can fetch):

```sh
git checkout v<version>
mcp-publisher login github
mcp-publisher publish          # reads ./server.json
```

A metadata-only failure can be retried; do not republish the npm package to fix it. The registry is in
preview, so its schema can change: the fields we use are checked against
`https://static.modelcontextprotocol.io/schemas/<version>/server.schema.json`, and `server.json` names
that schema in `$schema`.

## Which version to dispatch

Below 1.0 the **minor is the breaking channel**: a minor means someone must read the notes and act;
a fix or non-breaking feature is a **patch**, whatever the commit type says. Never edit the version
in `package.json`; changelogen bumps it in the workflow. `scripts/check-release-version.mjs` refuses a
patch while a breaking commit is pending; `-f allow-breaking-patch=true` overrides it when nothing
published depends on the old shape, and still prints the breaking subjects.

## What the package ships

The `files` list in `package.json` (`pnpm pack` runs `prepack`, a full build). `AGENTS.md` and
`.agentDocs/` are not shipped, so a link from a shipped doc into either is dead for an npm user, and
every doc a shipped doc links to must itself be in `files`.

Verify the tarball, not the list: `npm pack --dry-run` shows what is in it; to prove it runs, install
the `.tgz` into an empty project and check `./node_modules/.bin/home-hosted --version`, that `up`
serves the stock UI at `/`, and that `/openapi/spec.json` answers `200`.
