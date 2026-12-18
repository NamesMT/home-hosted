/**
 * The agent skill `home-hosted` ships: an Agent Skills folder (agentskills.io) whose catalog entry
 * names the panel, so a coding agent asked to run or restart a server reaches for the panel that
 * already supervises it instead of starting a second copy.
 *
 * The body is written for a model. Every command in it is rendered with the exact invocation that
 * reaches *this* panel (`hh`, or an absolute `node …/home-hosted.mjs --home …`), because a skill that
 * says `hh status` on a machine where `hh` is not on the agent's PATH, or where the panel lives in a
 * non-default home, sends the agent to a command that fails or to a panel that is not there.
 * `test/helpers/agent-skill.test.ts` checks every command and flag it names against `src/cli.ts`.
 */

/** The skill's folder name and its frontmatter `name`: the spec requires the two to agree. */
export const AGENT_SKILL_NAME = 'home-hosted'

/**
 * The only text a client reads before deciding to load the skill, so it names the situations an agent
 * recognises rather than features. The spec caps it at 1024 characters; every session pays for it.
 */
export const AGENT_SKILL_DESCRIPTION = 'Inspect and control the long-lived servers a home-hosted panel supervises: what is declared, what is running, why one died. Use when asked to start, stop, restart or debug a service, bot, gateway, database or web app; when one is down, unreachable or its port is taken; when choosing a port for something new; or before leaving a process running from a shell. Also for scheduled jobs, dynamic DNS, reverse proxy routes and backups on a home-hosted panel. Works on the panel on this machine (the CLI is named below) and on a panel elsewhere — another host, a container, or a server you only reach over HTTP — whose JSON API the same commands describe.'

/** Replaced in the body by the command that reaches this panel. */
const HH = '{{hh}}'

const AGENT_SKILL_BODY = `# home-hosted

home-hosted is the control panel that supervises the long-lived processes on this machine. It holds
the declaration of every server (program, port, working directory) and knows which are running, so
**look before you start anything**. On this machine it is run as:

\`\`\`sh
${HH}
\`\`\`

Every command below is written out in full. \`<command> --help\` prints a command's flags; \`--json\`
prints one document when you read the result programmatically.

**Those commands need to run on the machine holding this panel.** Managing a panel anywhere else
— another host, a container, a server you only reach over the network — uses the HTTP API instead:
see [Over HTTP](#over-http-including-a-panel-on-another-machine), near the end. Everything that
acts on servers, jobs or settings is a route there too; \`up\`, \`down\`, \`service\` and \`migrate\` are
not — they run the panel itself, and a panel you cannot reach over the network cannot be started
over it either.

## Look first

| What | Command |
| --- | --- |
| is the panel up, at which address | \`${HH} status\` |
| every server declared, and the state of each | \`${HH} ls\` |
| one server's whole declaration and live state | \`${HH} show <id>\` |
| what is actually running, and what it costs | \`${HH} usage\` |

If \`status\` says the panel is not running, \`${HH} up\` starts it in the background. \`status\`, \`ls\`,
\`show\`, \`add\`, \`edit\`, \`rm\` and \`secret\` work either way; starting, stopping and jobs need the panel up. Servers in
another workspace: add \`--workspace <id>\`.

## Act through it

| Need | Command |
| --- | --- |
| start, stop or restart one server | \`${HH} start <id>\`, \`${HH} stop <id>\`, \`${HH} restart <id>\` |
| release a verified stale listener | \`${HH} free-port <id>\`, or \`${HH} start <id> --free-port\` |
| why it died | \`${HH} logs <id> --lines 200\` (\`--follow\` to watch) |
| declare a new server | \`${HH} add <id> --port <n> --cwd <absolute dir> -- <program> [args…]\` |
| change any field of one | \`${HH} edit <id> --set port=4001 --set env.NODE_ENV=production\`, \`--unset env.X\` (then \`restart <id>\` when it says so) |
| remove one | \`${HH} rm <id> --yes\` (stops it first; ask the user before you do) |
| run its deploy steps | \`${HH} deploy <id>\` |
| scheduled jobs | \`${HH} job ls\`, \`${HH} job run <id>\`, \`${HH} job log <id>\`; \`job add <id> [--schedule "<cron>"] -- <program>\`, \`job edit <id> --set …\` |

## Get these right

- **Never start a second copy** of a declared server from a shell, \`nohup\`, \`tmux\` or a hand-written
  unit: it steals the port and fights the panel. Something that should outlive your session is
  declared with \`add\` and started with \`start\`.
- **Identify the listener first.** Stop a managed server through its workspace. \`free-port\`
  can terminate an unrelated process or stop a Docker container. If ownership is unclear,
  leave it running and report the conflict.
- **\`restart <id>\` restarts one server.** \`${HH} down\`, and \`${HH} restart\` with no id, stop the panel and
  its non-persistent servers. Persistent entries stay up.
- **After \`--\` comes a program and its arguments, not a shell line**: \`-- node server.js\`, never
  \`-- "node server.js"\`. For a pipeline, \`-- sh -c '…'\`.
- **Pass \`--cwd\` as an absolute path**, and a \`--port\` no server in \`ls\` uses.
- **\`--autostart\` or \`--persistent\`: ask which.** \`--autostart\` starts it with the panel;
  \`--persistent\` keeps it running under its own supervisor even while the panel is down or upgrading.
- **Secrets never go on a command line or in a config file.** Declare the name with
  \`--secret-env NAME\`, then ask the user to run \`${HH} secret set <id> NAME\`, which prompts without
  echo. \`--stdin\` reads the value from a pipe instead.

## Over HTTP, including a panel on another machine

**The commands above run on the machine that holds this panel**: they read its state through
\`--home\`. A panel anywhere else — another host, a container, another user, or a server you only reach
over the network — is managed through its HTTP API instead. The API manages servers and jobs, not
the panel process itself: \`up\`, \`down\`, \`service\` and \`migrate\` are local commands.

\`\`\`sh
# The panel's origin. HTTPS only: a credential over plain http is a leaked credential.
PANEL=https://panel.example.org

# The credential comes from the environment, never from a command line or this conversation.
# \`hh_api\` sends it on stdin, so it is not visible in \`ps\`, shell history, or a copied command.
hh_api() {
  printf 'Authorization: Bearer %s\\n' "$HHOSTED_TOKEN" \\
    | curl --proto '=https' --fail-with-body -sS -H @- "$@"
    | curl --proto '=https' --fail-with-body -sS -H @- "$@"
}

hh_api "$PANEL/api/state"                                  # the workspaces, and which is default
hh_api "$PANEL/api/servers?workspace=default"              # what is declared and what is running
hh_api -X POST -d '{}' "$PANEL/api/servers/<id>/restart?workspace=default"
\`\`\`

- **Where the credential comes from.** Use the client's own enrolled credential when it has one.
  Otherwise have the user put \`HHOSTED_TOKEN\` in the environment — as \`<account>:<secret>\`, the pair
  \`account create\` prints — and never ask for it in chat, and never write it into a file or a command.
- **Look first, change second.** \`GET /api/state\` lists the workspaces, \`GET /api/servers\` one
  workspace's servers, \`GET /api/servers/<id>\` a single declaration, \`GET /api/servers/<id>/logs\`
  what it printed. A credential with \`read\` covers all of them and changes nothing.
- **\`POST /api/servers/<id>/restart\`** (also \`/start\`, \`/stop\`) needs \`lifecycle\` among its scopes.
  \`read\` alone cannot start or stop anything, and \`admin\` amounts to a shell on that machine.
- **\`GET /healthz\` is a liveness check, not proof of identity**: any service can answer it. Use it to
  see whether the panel is up, and rely on the credential and the certificate for trust.
- **Never guess a workspace.** A server id is unique only inside one, and an omitted \`workspace\`
  means that panel's default — pass it explicitly, from \`/api/state\`.
- **Everything else is in \`GET /openapi/spec.json\`**: every route, its request and its response.
  Live state is \`GET /api/events\` (server-sent events).
- **A certificate you must not accept.** If the origin is untrusted, stop and tell the user. Never
  pass \`-k\`/\`--insecure\`, and never fall back to \`http://\` because TLS did not work.

## Verify the result

Use the same panel and workspace for the read, change and follow-up.
Keep credentials out of chat and logs.

| Task | Read first | Check after changing |
| --- | --- | --- |
| Server | \`${HH} show <id>\` | Confirm the expected port and health. Inspect logs if it exits. |
| Job | \`GET /api/jobs\` | Check \`GET /api/jobs/<id>/runs\` for the exit result. A manual run can repeat side effects. |
| Dynamic DNS | \`GET /api/ddns\` | Verify the hostname resolves to the intended address. |
| Reverse proxy | \`GET /api/proxy\` | Check \`applyError\` even on HTTP 200. Test the route and certificate. |
| Backup | \`GET /api/backups\` | Review the restore plan before confirming any overwrite. |

For LAN or proxy access, keep authentication enabled and replace the first-run secret.
Recommend a long, unique secret. Never weaken authentication to fix a connection issue.
`

export interface AgentSkillInput {
  /** The release writing it: a later release refreshes it, an earlier one leaves it alone. */
  version: string
  /** The shell words that reach this panel, e.g. `hh` or `/usr/bin/node /opt/hh/bin/home-hosted.mjs`. */
  command: string
  /** The panel home it points at: `up` refreshes only the skill that names its own home. */
  home: string
}

/** The whole `SKILL.md`. Deterministic, so "current" is a byte comparison. */
export function renderAgentSkill(input: AgentSkillInput): string {
  return [
    '---',
    `name: ${AGENT_SKILL_NAME}`,
    // Quoted (JSON strings are valid YAML double-quoted scalars): an unquoted `: ` is the documented
    // cross-client breakage, and a Windows home carries backslashes.
    `description: ${JSON.stringify(AGENT_SKILL_DESCRIPTION)}`,
    'license: MIT',
    'metadata:',
    '  author: NamesMT',
    `  version: ${JSON.stringify(input.version)}`,
    `  home: ${JSON.stringify(input.home)}`,
    '  homepage: "https://github.com/NamesMT/home-hosted"',
    '---',
    '',
    AGENT_SKILL_BODY.replaceAll(HH, input.command).trimEnd(),
    '',
  ].join('\n')
}

/** The frontmatter block of a `SKILL.md`, or `null` when it has none. Tolerates a BOM and CRLF. */
export function frontmatterOf(content: string): string | null {
  const normalised = content.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  if (!normalised.startsWith('---\n'))
    return null
  const end = normalised.indexOf('\n---', 3)
  return end === -1 ? null : normalised.slice(4, end)
}

/**
 * One indented `metadata.<key>` value from a `SKILL.md`, or `null` when it is absent or empty.
 *
 * A targeted scan rather than a YAML parser: one string is needed, and a hand-edited file a strict
 * parser rejects should still be recognised and replaced. No overlapping quantifiers, because the
 * file is not the panel's to trust.
 */
export function skillMetadata(content: string, key: 'version' | 'home'): string | null {
  const frontmatter = frontmatterOf(content)
  if (frontmatter === null)
    return null
  const match = new RegExp(`^[ \\t]+${key}:`, 'm').exec(frontmatter)
  if (match === null)
    return null
  const value = (frontmatter.slice(match.index + match[0].length).split('\n', 1)[0] ?? '').trim()
  return unquote(value) || null
}

function unquote(value: string): string {
  if (value.startsWith('"')) {
    try {
      return String(JSON.parse(value))
    }
    catch {
      return value.slice(1, value.endsWith('"') && value.length >= 2 ? -1 : undefined).trim()
    }
  }
  if (value.startsWith('\''))
    return value.slice(1, value.endsWith('\'') && value.length >= 2 ? -1 : undefined).trim()
  return value
}
