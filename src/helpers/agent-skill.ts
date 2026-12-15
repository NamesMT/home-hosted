/**
 * The agent skill `home-hosted` ships.
 *
 * A coding agent that is asked to run, restart or debug the servers on this machine should reach
 * for the panel before it reaches for `tmux`, a `nohup`, or a systemd unit written by hand. It will
 * only do that if the panel is in the list of things it knows about, so this module carries the
 * Agent Skills folder (`agentskills.io`) that names `home-hosted` in its catalog entry and teaches
 * the agent the handful of commands that matter.
 *
 * The body is written for a model, not for a person: every rule resolves a way an agent gets this
 * wrong (inventing a server that is already declared, killing a process behind the panel's back,
 * treating `--scope read` as enough to act). Nothing here is version-specific beyond the commands
 * in `SYNOPSIS`, so it stays true across releases except where a command is added.
 *
 * Progressive disclosure is the whole point: the catalog costs the agent one line until a task
 * matches it, so this file must stay small and its `description` must be the only thing earning
 * the load.
 */

/** The skill's folder on disk, and its `name` in frontmatter: the two must agree. */
export const AGENT_SKILL_NAME = 'home-hosted'

/** Tools the skill tells an agent to use, offered to clients that read `allowed-tools`. */
export const AGENT_SKILL_TOOLS = ['Bash']

/**
 * The frontmatter `description`.
 *
 * This is the only text a client shows when it decides whether to load the skill, so it names the
 * situations an agent recognises (a server that died, a port in use, "start X", "why is Y not
 * responding") rather than the feature list. The spec caps it at 1024 characters; this sits well
 * under that, because a long description is a long catalog line in every session.
 */
export const AGENT_SKILL_DESCRIPTION = 'Run, restart and inspect the long-lived servers on this machine through the home-hosted panel, which already knows what is declared and what is actually running. Use when asked to start, stop, restart or free the port of a service, when a server, bot, gateway, database or web app is down or unreachable, when choosing a port for something new, when a process should survive this session or a reboot, or instead of leaving a server running from a shell or writing a systemd unit by hand.'

/**
 * The instructions. Deliberately ordered by what an agent needs first (what exists) and kept to
 * the commands an agent actually types; the panel's UI, backups and the proxy are out of scope
 * here and are named once, at the end, as "not part of this".
 */
const AGENT_SKILL_BODY = `# home-hosted

\`home-hosted\` (short name \`hh\`) is the control panel that supervises the long-lived processes on
this machine. It already holds the declaration of every server, so **look before you start anything**.

## The rule that matters most

**Before you launch a server yourself, check whether the panel already has it.** Starting a second
copy of a service the panel supervises steals its port and fights it for the process. The panel is
the source of truth for what a server is called, which port it owns and whether it is up.

\`\`\`sh
hh status              # is the panel running, on which port, and how many servers are up
hh ls                  # every server this workspace declares
hh usage               # what is actually running and eating the machine
\`\`\`

If the panel is not running, \`hh up\` starts it (detached) and prints the sign-in it generated.
Every command below works while the panel is up; \`ls\`, \`add\`, \`secret\`, \`backup\` and \`status\`
also work while it is down, because they read the config rather than the panel.

## Commands an agent needs

| Need | Command |
| --- | --- |
| what exists, and is it up | \`hh ls\`, \`hh status --json\` |
| start / stop / restart one server, leaving the panel up | \`hh start <id>\`, \`hh stop <id>\`, \`hh restart <id>\` |
| the port is taken by a stale process | \`hh free-port <id>\` |
| declare a new server | \`hh add <id> --port <n> -- <command> [args…]\` |
| its secret environment, prompted without echo | \`hh secret set <id> NAME\` (the value is never printed back) |
| why it died | \`hh logs <id>\` (\`--follow\` to watch) |
| run its deploy steps | \`hh deploy <id>\` |
| scheduled jobs | \`hh job ls\`, \`hh job run <id>\`, \`hh job log <id>\` |
| start it at boot | \`hh service install\` |

\`hh <command> --help\` prints that command's own flags; \`--json\` prints one document. Use \`--json\`
when you are reading the result programmatically.

## Things to get right

- **\`command\` is a program, not a shell line.** \`hh add web -- node server.js\` — not
  \`-- "node server.js"\`, which looks for a program with that whole name.
- **Pick a free port and let the panel own it.** A server with a \`port\` gets the readiness wait,
  the health probe and port-conflict handling. Do not pick a port already in \`hh ls\`.
- **\`persistent\` vs \`autostart\`.** \`autostart\` brings a server back with the panel; \`persistent\`
  keeps it alive *under its own supervisor* even when the panel stops or upgrades. Ask which the
  user wants rather than assuming — they differ on what happens during a restart.
- **Secrets go in the secret store, never in a command line or a config file.** Declare the name
  with \`--secret-env NAME\` and set the value with \`hh secret set\`. Arguments end up in the
  process table.
- **Do not kill a panel-supervised process by pid.** If it is dead or wedged, \`hh stop <id>\` then
  \`hh start <id>\`; a port held by something the panel no longer owns is \`hh free-port <id>\`.
- **A \`read\`-scoped credential cannot start or stop anything.** For scripting over HTTP, mint one
  with the scope the task needs: \`hh account create agent --scope read,lifecycle\`. Treat an
  \`admin\` credential as a shell on this machine.
- **Never \`--with-persistent\` (or \`hh down\`) as a shortcut for stopping one server.** \`down\` stops
  the panel and everything it started.

## Reach it without the CLI

The same operations are a JSON API and an MCP-style tool surface: \`GET /api/state\`,
\`POST /api/servers/<id>/restart\`, \`GET /api/events\` for live SSE. Every route is documented at
\`GET /openapi/spec.json\` (browse \`/openapi/ui\`), and \`import { createClient } from 'home-hosted/client'\`
gives a typed client. \`GET /healthz\` needs no credential and answers \`503\` while any server needs
attention — that is the cheap check before a deeper one.

Backups, the reverse proxy, dynamic DNS and the web UI are not part of this skill; the README and
\`docs/\` cover them.
`

/** How a skill marks itself as ours: an agent's own version field is free-form, so keep it plain. */
export interface AgentSkill {
  /** The published release that wrote it. */
  version: string
  /** Frontmatter `name`: the folder name and the catalog name. */
  name: string
  /** The whole `SKILL.md`, frontmatter included. */
  content: string
}

/**
 * The `SKILL.md` for a release.
 *
 * `version` is what makes the refresh possible: a skill written by an older release is recognised
 * and rewritten, and one written by a newer release (a second install this machine has) is left
 * alone rather than downgraded.
 */
export function agentSkill(version: string): AgentSkill {
  const content = [
    '---',
    `name: ${AGENT_SKILL_NAME}`,
    // Quoted: the description carries `: ` in "when asked to", which a strict YAML reader rejects
    // unquoted, and the spec's own guidance calls that out as the common cross-client breakage.
    `description: "${AGENT_SKILL_DESCRIPTION.replaceAll('"', '\\"')}"`,
    `license: MIT`,
    `allowed-tools: ${AGENT_SKILL_TOOLS.join(' ')}`,
    'metadata:',
    '  author: NamesMT',
    `  version: "${version}"`,
    '  homepage: "https://github.com/NamesMT/home-hosted"',
    '---',
    '',
    AGENT_SKILL_BODY.trimEnd(),
    '',
  ].join('\n')
  return { version, name: AGENT_SKILL_NAME, content }
}

/**
 * The `metadata.version` a `SKILL.md` on disk declares, or `null` when it carries none.
 *
 * Read with a targeted scan rather than a YAML parser: the only thing needed is one string in the
 * frontmatter, and a hand-edited skill that a strict parser rejects should still be replaced.
 */
export function skillVersionOf(content: string): string | null {
  const frontmatter = frontmatterOf(content)
  if (frontmatter === null)
    return null
  // Anchored with no overlapping quantifiers: `version:` is matched, then the value is unwrapped by
  // plain string operations. A single loose regex (`[ \t]*["']?(.+?)["']?[ \t]*$`) backtracks
  // super-linearly on a long run of spaces, and this parses a file the panel does not control.
  // Any indentation: a hand-reformatted frontmatter (four spaces, a tab) is still ours, and reading
  // it as "no version" would rewrite the skill on every `up` instead of only on a real upgrade.
  const match = /^[ \t]+version:/m.exec(frontmatter)
  if (match === null)
    return null
  const rest = frontmatter.slice(match.index + match[0].length)
  const line = rest.split('\n', 1)[0] ?? ''
  const value = line.trim()
  if (value.length === 0)
    return null
  const quote = value[0]
  const unwrapped = quote === '"' || quote === '\''
    ? (value.endsWith(quote) && value.length >= 2 ? value.slice(1, -1) : value.slice(1))
    : value
  const trimmed = unwrapped.trim()
  return trimmed.length === 0 ? null : trimmed
}

/** The frontmatter block of a `SKILL.md`, or `null` when it has none. */
export function frontmatterOf(content: string): string | null {
  // A BOM or CRLF breaks a naive `startsWith('---')`: editors on Windows add both.
  const normalised = content.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  if (!normalised.startsWith('---\n'))
    return null
  const end = normalised.indexOf('\n---', 3)
  if (end === -1)
    return null
  return normalised.slice(4, end)
}
