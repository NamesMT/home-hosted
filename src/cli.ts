import type { SubCommandsDef } from 'citty'
import type { CommandShape } from './cli/args'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { defineCommand, runCommand } from 'citty'
import { API_TOKEN_SCOPES as SCOPES } from '#src/shared/api-scopes'
import { errorMessage } from '#src/shared/error-message'
import { applyDirFlags, extractDirFlags, flagTarget, rejectUnknownFlags, resolveInvocation } from './cli/args'
import { cyan, dim, fail, heading, invocation as invokedAs, treatClosedReaderAsDone } from './cli/io'
import { nearestWord } from './cli/nearest'
import { NANNY_COMMAND } from './helpers/runtime'
import { appVersion } from './helpers/version'

/**
 * The command line. Before citty sees anything, `--home`/`--project` are applied (because
 * `#src/helpers/paths.ts` resolves at import time) and the curated surface is decided. Only node
 * builtins, citty and path-free modules are imported statically; every command is a lazy import.
 */

const CLI_ENTRY = fileURLToPath(import.meta.url)

const HEADER = 'home-hosted — a control panel for the processes on your home server'

/** The curated prose: one piece per command, so the full reference and `<command> --help` share lines. */
const SYNOPSIS: Record<string, string> = {
  'up': 'home-hosted up [options]',
  'down': 'home-hosted down [--with-persistent]',
  'restart': 'home-hosted restart [<id>] [options]',
  'discover': 'home-hosted discover [--json]',
  'settings': 'home-hosted settings show|set|patch|tls [options] [--json]',
  'status': 'home-hosted status [--server <id>] [--workspace <id>] [--attention] [--upgrade [--verify-version <version>]] [--json]',
  'doctor': 'home-hosted doctor [--all] [--json]',
  'host': 'home-hosted host [--metrics] [--json]',
  'logs': 'home-hosted logs [<id>|--all|--files] [--file <name> [--out <path>]|--clear [--persisted] [--yes]] [--lines <n>] [--search <text>] [--stream <name>] [--since <when>] [--timestamps] [--follow] [--json] [--workspace <id>]',
  'usage': 'home-hosted usage [<id>] [--since <when>] [--workspace <id>] [--json]',
  'backup': 'home-hosted backup [ls|list|create|restore|test|copy|rm|password] [options]',
  'start': 'home-hosted start <id> [--workspace <id>] [--free-port] [--json]',
  'stop': 'home-hosted stop <id> [--orphan] [--workspace <id>] [--json]',
  'free-port': 'home-hosted free-port <id> [--workspace <id>] [--json]',
  'account': 'home-hosted account create|ls|edit|grant|secret|revoke|reset|shared|disable-auth|enable-auth [<id>] [options]',
  'setup-temp': 'home-hosted setup-temp [--wsl] [--download|--no-download] [--clear]',
  'mcp': 'home-hosted mcp [--scope <scopes>] [--print-config]',
  'skills': 'home-hosted skills [install|update|status|uninstall] [--target agents|claude] [--dir <path>] [--json] | skills export <dir|->',
  'migrate': 'home-hosted migrate [--dry-run] [--yes]',
  'init': 'home-hosted init [options]',
  'ui-switch': 'home-hosted ui-switch [options]',
  'ui-update': 'home-hosted ui-update [options]',
  'ui-revert': 'home-hosted ui-revert',
  'service': 'home-hosted service [install|uninstall|status] [--user|--system|--startup] [--print]',
  'add': 'home-hosted add <id> [--template http|tcp|worker] [--port <n>] [--cwd <dir>] [--workspace <id>] [--persistent] [--autostart] [--secret-env <names>] [--deploy-step <command>]… [--set <key=value>]… [--patch <file|->] -- <command> [args…]',
  'ls': 'home-hosted ls [--workspace <id>] [--all] [--port <n>] [--json]',
  'diagnose': 'home-hosted diagnose <id> [--resources] [--workspace <id>] [--json]',
  'activity': 'home-hosted activity [--server <workspace>/<id>] [--limit <n>] [--json]',
  'notify': 'home-hosted notify ls|add|edit|rm|token|detect-chats|defaults|preview|test [--workspace <id>] [--json]',
  'clone': 'home-hosted clone <source> <id> --port <n|none> [-w <workspace>] [--apply] [--json]',
  'show': 'home-hosted show <id> [--events <n>|--sources|--compare <id>|--check-path <path>] [--workspace <id>] [--json]',
  'edit': 'home-hosted edit <id> [--set <key=value>]… [--unset <key>]… [--deploy-step <command>]… [--patch <file|->] [--dry-run [--summary] | --if-preview <previewId>] [--workspace <id>] [--json]',
  'rm': 'home-hosted rm <id> [--yes] [--workspace <id>] [--json]',
  'workspace': 'home-hosted workspace ls|add|rename|rm|settings|start-all|stop-all [<id>] [--workspace <id>] [--label <name>] [--with-persistent] [--yes] [--json]',
  'secret': 'home-hosted secret set|unset|ls <id> [NAME] [--declare] [--stdin] [--workspace <id>] [--json]',
  'import': 'home-hosted import pm2|compose <file> [--confirm] [--dry-run] [--allow-js] [--env <name>] [--id <id>] [--workspace <id>] [--json]',
  'deploy': 'home-hosted deploy <id> [--no-wait] [--workspace <id>] [--json]',
  'bulk': 'home-hosted bulk start|stop|restart|maintenance|edit <id,id,...> --workspace <id> [--for 30m|off] [--set <key=value>] [--if-preview <previewId>] [--apply] [--json]',
  'snooze': 'home-hosted snooze <id> [30m|2h|3d|off] [--workspace <id>] [--json]',
  'deploy-hook': 'home-hosted deploy-hook <id> [--create | --off] [--yes] [--workspace <id>] [--json]',
  'job': 'home-hosted job ls|add|edit|rm|run|stop|enable|disable|runs|log [<id>] [--schedule <cron>] [--set <key=value>]… [--detach] [--run <runId>] [--lines <n>] [--search <text>] [--follow] [--workspace <id>] [--json]',
  'ddns': 'home-hosted ddns status|providers|settings|account|credentials|add|edit|rm|on|off|check|clear-credentials|rm-account [--workspace <id>] [--json]',
  'proxy': 'home-hosted proxy ls|add|edit|rm|enable|disable|on|off|settings|status|apply|revert|retry-cert|cert|install [<id>] [options] [--json]',
  'history': 'home-hosted history ls|undo [<id>] [--server <id>] [--workspace <id>|--panel] [--limit <n>] [--yes] [--json]',
}

const SUMMARIES: Record<string, string> = {
  'up': 'start it in the background (detached)',
  'down': 'stop it, and everything it supervises',
  'restart': 'down then up — or one server, given an id',
  'discover': 'list running panels registered by this user and their CLI arguments',
  'settings': 'read or change panel-wide settings and panel TLS certificates',
  'status': 'is it running, where, and which servers or jobs need attention, with the reason',
  'logs': 'show, filter, list, export or clear server, job and panel logs',
  'doctor': 'check for problems and say how to fix each; changes nothing',
  'host': 'live host vitals (CPU, memory, disks, temperature) or Prometheus metrics',
  'usage': 'live CPU and memory per server, loudest first — or one server\'s recorded history, given an id',
  'backup': 'list, create, restore, test, copy or remove a backup archive',
  'start': 'start one server, leaving the panel up',
  'stop': 'stop one server, leaving the panel up',
  'free-port': 'free the port a server needs, so it can start',
  'setup-temp': 'teach the panel how to read this machine\'s CPU temperature',
  'mcp': 'serve the panel to an AI tool as an MCP server over stdio',
  'skills': 'give the coding agents on this machine a skill that finds the panel',
  'migrate': 'bring the config up to this release\'s schema',
  'init': 'scaffold a project that keeps its state in the repo',
  'ui-switch': 'install a UI from a release asset, a zip file or a URL',
  'ui-update': 'bring the installed UI up to date, or pick a release',
  'ui-revert': 'go back to the stock control panel UI',
  'service': 'start the panel at boot with systemd, launchd or Task Scheduler',
  'add': 'declare a server, through the panel or straight into servers.config.json',
  'ls': 'list the servers a workspace declares, live when the panel is up',
  'diagnose': 'summarize one server’s health, recent events and next checks',
  'activity': 'combine audit and recent service events, newest first',
  'notify': 'workspace notification destinations (Telegram, webhooks), bot tokens, quiet hours, preview and tests',
  'clone': 'preview a disabled copy of a server without retrieving secrets',
  'show': 'one server\'s whole declaration, its live state and its recent events',
  'edit': 'change any field of a server: --set key=value, --unset key, or a --patch file',
  'rm': 'stop a server and remove its declaration',
  'workspace': 'list, add, rename, remove, configure settings, or start/stop all servers in a workspace',
  'secret': 'a server\'s secret environment — the names are listed, the values never printed',
  'import': 'bring a pm2 ecosystem or a compose stack in as server entries',
  'deploy': 'run an entry\'s deploy steps, then wait until it is up and healthy again',
  'bulk': 'preview or apply a workspace operation to named servers',
  'snooze': 'silence one server\'s alerts for a while',
  'deploy-hook': 'deploy an entry when its repository is pushed to',
  'job': 'a workspace\'s jobs: `ls` what is scheduled, `run` or `stop` one now, read its `runs` and `log`',
  'ddns': 'set up dynamic DNS and inspect workspace hostnames',
  'proxy': 'the HTTPS reverse proxy: list, add, change or remove a route, switch it on or off',
  'history': 'what changed in the config, by whom — and take one change back',
  'account': 'the panel\'s accounts: create, list, edit, set a secret, revoke, recover',
}

type OptionLine = [left: string, right: string]

interface OptionSection {
  heading: string
  lines: OptionLine[]
}

const OPTION_WIDTH = 21

const UP_SECTION: OptionSection = {
  heading: 'Options for up',
  lines: [
    ['-p, --port <port>', 'control panel port (default: 3999); saved to settings.json'],
    ['--host <bind>', 'local | lan | an ipv4 address (default: local); saved to settings.json'],
    ['--open', 'open the panel in a browser once it is up'],
    ['--no-autostart', 'do not start the entries marked autostart'],
    ['--foreground', 'run in this process instead of detaching (systemd/docker)'],
    ['--print-config', 'print the effective config and exit — starts nothing, sets no secret'],
  ],
}

const STATUS_SECTION: OptionSection = {
  heading: 'Options for status',
  lines: [
    ['--server <id>', 'compact JSON for this exact id across workspaces'],
    ['-w, --workspace <id>', 'compact JSON for one workspace'],
    ['--attention', 'compact JSON for flagged services and reported problems'],
    ['--upgrade', 'compare CLI and panel versions, cached release notes and restart impact as JSON'],
    ['--verify-version <version>', 'with --upgrade: require the expected panel release, healthy probe and inventory'],
    ['--json', 'print machine-readable JSON: `entries` (every server) and `problems` come first'],
  ],
}

const DOCTOR_SECTION: OptionSection = {
  heading: 'Options for doctor',
  lines: [
    ['--all', 'show the checks that passed too'],
    ['--json', 'print one document: ok, checks; exits 1 on a problem, not on a warning'],
  ],
}

const LOGS_SECTION: OptionSection = {
  heading: 'Options for logs',
  lines: [
    ['<id>', 'one server\'s own log instead of the panel console (optional); <workspace>/<id> works too'],
    ['--all', 'every server\'s and job\'s log at once, in the order written; -w keeps to one workspace'],
    ['--files', 'list on-disk log files and rotations for every server in the workspace'],
    ['--file <name>', 'read one rotated log file for <id>; add --out <path> to save it to disk'],
    ['--clear', 'clear the in-memory log buffer for <id>; add --persisted [--yes] to delete persisted log files too'],
    ['--lines <n>', 'how many lines to show: 1 or more (default 50), or `all`'],
    ['--search <text>', 'only lines containing it, in any case; every filter reads the whole log (with --all the last 100,000 lines of each), then keeps the last --lines'],
    ['--stream <name>', 'only stdout, stderr or system (what the panel itself noted); needs an id or --all'],
    ['--since <when>', 'only lines since an age (30m, 2h, 3d) or an ISO date; needs an id or --all, not with --follow'],
    ['--timestamps', 'put each line\'s date and time before it; needs an id'],
    ['--follow', 'keep printing as the panel writes (like tail -f)'],
    ['--json', 'print machine-readable JSON (one object per line with --follow)'],
    ['-w, --workspace <id>', 'the workspace the server is in (default: the panel\'s default)'],
  ],
}

const USAGE_SECTION: OptionSection = {
  heading: 'Options for usage',
  lines: [
    ['<id>', 'that server\'s recorded CPU and memory, with its crashes and restarts, instead of the live list'],
    ['--since <when>', 'how far back: an age (30m, 24h, 7d) or an ISO date, 7 days at most (default 24h); needs an id'],
    ['-w, --workspace <id>', 'the workspace the server is in (default: the panel\'s default); needs an id'],
    ['--json', 'print machine-readable JSON'],
  ],
}

const BACKUP_SECTION: OptionSection = {
  heading: 'Arguments for backup',
  lines: [
    ['ls | list | create | restore', 'what to do (default: list)'],
    ['test <name>', 'restore it into a temporary folder and list what would not come back; changes nothing'],
    ['copy <name>', 'send an archive off the machine again, with the configured off-site command'],
    ['rm <name> [--yes]', 'delete a stored backup archive (asks first)'],
    ['password [--unset]', 'store (asked for without echo) or forget the password of encrypted automatic backups'],
    ['<name>', 'the archive, for restore, test, copy and rm — `backup ls` shows them'],
    ['--from <path>', 'restore or test an archive file anywhere on this machine, instead of a name'],
    ['--include <ids>', 'comma-separated item ids to act on (required for create/restore)'],
    ['--all', 'act on everything; one of --include or --all is required'],
    ['--exclude <ids>', 'leave these out; --all --exclude global:secrets keeps the accounts out of the archive'],
    ['--encrypt', 'create: encrypt it with a password asked for without echo'],
    ['--password <text>', 'deprecated — shows in shell history; use HHOSTED_BACKUP_PASSWORD or --encrypt'],
    ['--confirm', 'apply without asking (create and restore plan first)'],
    ['--json', 'print the plan or the result as JSON'],
  ],
}

const SERVER_SECTION: OptionSection = {
  heading: 'Arguments for stop/free-port',
  lines: [
    ['<id>', 'the server id from servers.config.json'],
    ['--orphan', 'with stop: stop an orphaned process left behind by a removed entry'],
    ['-w, --workspace <id>', 'the workspace to act in (default: the default workspace)'],
    ['--json', 'print one document: ok, id, workspaceId, status, health; a refusal adds error and code, and exits 1'],
  ],
}

const START_SECTION: OptionSection = {
  heading: 'Arguments for start',
  lines: [
    ['<id>', 'the server id from servers.config.json'],
    ['-w, --workspace <id>', 'the workspace to act in (default: the default workspace)'],
    ['--free-port', 'free the port first, then start — what the panel\'s "Kill what holds port N" button does'],
    ['--json', 'print one document: ok, id, workspaceId, status, health; a refusal adds error and code, and exits 1'],
  ],
}

const PERSISTENT_LINE: OptionLine = ['--with-persistent', 'stop the persistent entries too (default: leave them running)']

const DOWN_SECTION: OptionSection = {
  heading: 'Options for down',
  lines: [PERSISTENT_LINE],
}

const RESTART_SECTION: OptionSection = {
  heading: 'Options for restart (and every option of up)',
  lines: [
    // Its own section: `restart` takes an id and `up` does not.
    ['<id>', 'restart just this server, leaving the panel up (optional)'],
    ['-w, --workspace <id>', 'the workspace to act in, with an id'],
    ['--json', 'with an id: print one document, as start does'],
    PERSISTENT_LINE,
  ],
}

const ACCOUNT_SECTION: OptionSection = {
  heading: 'Commands for account',
  lines: [
    ['create <id>', 'a new account; the secret is generated and shown once (HHOSTED_SECRET sets your own)'],
    ['--scope <scopes>', `comma-separated, any of ${SCOPES.join(', ')} (default: all)`],
    ['-w, --workspace <ids>', 'limit it to those workspaces (default: every workspace)'],
    ['--servers <ids>', 'limit start, stop, restart and deploy to these ids; - blocks all, edit with an empty string to clear'],
    ['ls', 'the ids, labels, scopes and whether each is enabled — never a secret'],
    ['--label <text>', 'create/edit: a human label (default: the id)'],
    ['edit <id>', 'change --scope, -w (\'\' clears the limit), --label, or --enable/--disable'],
    ['grant <id> --for <time>', 'add --scope for a while (30m, 1h, at most 7d), then drop it by itself; --end drops it now'],
    ['secret <id>', 'set that account\'s secret (prompts, or HHOSTED_SECRET for a script)'],
    ['revoke <id>', 'delete it; its sessions end immediately'],
    ['reset [id]', 'the recovery path: a fresh secret (or HHOSTED_SECRET) for an admin account, enabled'],
    ['shared', 'the one account every agent on this machine uses: its state, never its secret'],
    ['shared --create [--yes]', 'create it, after asking (default: every scope but admin; with -w, no proxy either)'],
    ['shared --rotate [--yes]', 'replace its secret, after asking'],
    ['shared --header <url>', 'print its Authorization header into a pipe, never on a terminal'],
    ['disable-auth', 'switch the guard off; the accounts are kept'],
    ['enable-auth', 'switch it back on'],
    ['--json', 'create, ls, edit, revoke, reset, shared: print one document on stdout'],
  ],
}

const SETUP_TEMP_SECTION: OptionSection = {
  heading: 'Options for setup-temp',
  lines: [
    ['--wsl', 'read the temperature through the Windows host (WSL2)'],
    ['--download', 'with --wsl: fetch LibreHardwareMonitor without asking (for a script)'],
    ['--no-download', 'with --wsl: never fetch it; report what is missing'],
    ['--clear', 'stop using the command and delete the helper'],
  ],
}

const SKILLS_SECTION: OptionSection = {
  heading: 'Commands for skills',
  lines: [
    ['install', 'write the skill to ~/.agents/skills and ~/.claude/skills (the default action), or to what --target/--dir name'],
    ['update', 'rewrite the skill only where it is already installed'],
    ['status', 'every root, and whether its skill is current; writes nothing'],
    ['uninstall', 'remove it from every root that has it, or from the ones named; nothing else is touched'],
    ['export <dir|->', 'write one untracked copy to <dir>/home-hosted/, or print it with -'],
    ['--target <name>', 'agents (~/.agents/skills) or claude (~/.claude/skills); repeat or comma-separate'],
    ['--dir <path>', 'a skills directory of your own: install records it so up keeps it current; repeat for more'],
    ['--json', 'print one document on stdout'],
  ],
}

const MCP_SECTION: OptionSection = {
  heading: 'Options for mcp',
  lines: [
    ['--scope <scopes>', 'what the tools may do: read, logs, lifecycle, config (default: all); tools/list hides the rest'],
    ['--print-config', 'print the {"mcpServers": …} entry an MCP client needs, with absolute paths'],
    ['--client <name>', 'with --print-config: json, claude or codex, the shape that client reads'],
  ],
}

const MIGRATE_SECTION: OptionSection = {
  heading: 'Options for migrate',
  lines: [
    ['--dry-run', 'print what would change, write nothing'],
    ['-y, --yes', 'apply without asking (or set HHOSTED_MIGRATE=allow)'],
  ],
}

const INIT_SECTION: OptionSection = {
  heading: 'Options for init',
  lines: [
    ['--dir <dir>', 'where to scaffold (default: ./my-servers)'],
    ['--name <name>', 'package name (default: the directory name)'],
    ['--pm <manager>', 'pnpm | npm | yarn | bun (default: the first one installed)'],
    ['--no-install', 'write the files, install nothing'],
    ['-y, --yes', 'take every default, ask nothing'],
  ],
}

const UI_SWITCH_SECTION: OptionSection = {
  heading: 'Options for ui-switch',
  lines: [
    ['--repo <owner/name>', 'release repo (default: NamesMT/home-hosted)'],
    ['--tag <tag>', 'release tag (default: this release\'s tag, or latest for another repo)'],
    ['--asset <name>', 'asset to install (exact or unambiguous match)'],
    ['--file <path|url>', 'install a zip from a local path or an http(s) URL'],
    ['--list', 'list the usable assets and install nothing'],
    ['--token <token>', 'GitHub token (or GITHUB_TOKEN / GH_TOKEN)'],
    ['-y, --yes', 'take the only asset instead of asking'],
  ],
}

const UI_UPDATE_SECTION: OptionSection = {
  heading: 'Options for ui-update',
  lines: [
    ['--check', 'report whether an update is available and install nothing'],
    ['--tag <tag>', 'install that release instead of asking'],
    ['--asset <name>', 'asset to install (defaults to the one in use)'],
    ['--old', 'list older releases instead of newer ones'],
    ['--repo <owner/name>', 'for a UI that does not declare its own repo'],
    ['--token <token>', 'GitHub token (or GITHUB_TOKEN / GH_TOKEN)'],
    ['-y, --yes', 'take the only release instead of asking'],
  ],
}

const SERVICE_SECTION: OptionSection = {
  heading: 'Options for service',
  lines: [
    ['install | uninstall | status', 'what to do (default: status)'],
    ['--user', 'a service for this account (default); on Linux, see loginctl enable-linger'],
    ['--system', 'a machine-wide service started at boot (needs sudo / an administrator)'],
    ['--startup', 'Windows: a Startup-folder entry at logon — needs no administrator, no restart policy'],
    ['--print', 'with install: print the unit to stdout and install nothing'],
  ],
}

const ADD_SECTION: OptionSection = {
  heading: 'Arguments for add',
  lines: [
    ['<id>', 'the new server id: lowercase letters, digits, - and _, starting with a letter or digit'],
    ['-- <command> [args…]', 'the command it runs, after a bare --'],
    ['--port <n>', 'the port it listens on'],
    ['--cwd <dir>', 'its working directory (relative: to --project)'],
    ['-w, --workspace <id>', 'the workspace to add it to (default: the default workspace)'],
    ['--persistent', 'keep it running when the panel stops'],
    ['--autostart', 'start it whenever the panel starts (an add does not start it)'],
    ['--template <name>', 'http or tcp with --port, or worker without a port'],
    ['--secret-env <names>', 'declare secret variable names (repeatable or comma-separated); then `secret set`'],
    ['--deploy-step <command>', 'one deploy step as a command line, "pnpm install"; repeat it in order'],
    ['--set <key=value>', 'any other field, as for edit (repeatable): --set env.NODE_ENV=production --set health.http.path=/healthz'],
    ['--patch <file|->', 'fields from a JSON file, or stdin'],
  ],
}

const EDIT_SECTION: OptionSection = {
  heading: 'Options for show, edit and rm',
  lines: [
    ['<id>', 'the server; show also takes <workspace>/<id>'],
    ['--sources', 'show where each saved field comes from'],
    ['--compare <id>', 'show differing field names in the same workspace'],
    ['--check-path <path>', 'test one local HTTP health path without saving'],
    ['--events <n>', 'with show: its last <n> events (starts, exits, crashes, health changes, deploys), also with the panel down'],
    ['--set <key=value>', 'a dotted key into the entry (port=8081, env.NODE_ENV=production, restart.maxRetries=5); a JSON value is parsed, anything else is text; repeatable'],
    ['--unset <key>', 'clear a field, or one key of a group (env.DEBUG, health.http.path); repeatable'],
    ['--deploy-step <command>', 'with edit: the new deploy steps, one command line each, replacing the old list'],
    ['--patch <file|->', 'a JSON object of fields; restart, health and stop merge key by key, anything else is replaced whole'],
    ['--dry-run', 'with edit: print the validated change, write nothing'],
    ['--if-preview <previewId>', 'save only the reviewed edit if the touched settings still match'],
    ['--summary', 'with edit --dry-run: omit patch values and check existing restart drift'],
    ['-y, --yes', 'with rm: remove without asking'],
    ['-w, --workspace <id>', 'the workspace that owns it (default: the default workspace)'],
    ['--json', 'print one document on stdout'],
  ],
}

const WORKSPACE_SECTION: OptionSection = {
  heading: 'Commands for workspace',
  lines: [
    ['ls', 'every workspace; live counts when the panel is up'],
    ['add [<id>] [--label <name>]', 'create one (the panel must be running)'],
    ['rename <id> <label>', 'change its display name'],
    ['rm <id> [--yes]', 'stop its servers and delete its config, secrets and logs'],
    ['settings show [-w <id>]', 'read workspace settings (server defaults, log persistence, notifications)'],
    ['settings set [key=value] [--set k=v]… [--unset k]…', 'change workspace settings (e.g. defaults.autostart=true, logs.persist=true)'],
    ['settings patch --file <path|-> [-w <id>]', 'apply a JSON workspace settings patch from a file or stdin'],
    ['start-all [-w <id>]', 'start every enabled server in the workspace'],
    ['stop-all [-w <id>] [--with-persistent] [--yes]', 'stop every server in the workspace (asks first)'],
    ['--json', 'print one document on stdout'],
  ],
}

const LS_SECTION: OptionSection = {
  heading: 'Options for ls',
  lines: [
    ['-w, --workspace <id>', 'the workspace to list (default: the default workspace)'],
    ['--all', 'list every workspace'],
    ['--port <n>', 'only the servers that declare this port, in every workspace, and which pid listens on it'],
    ['--json', 'print machine-readable JSON'],
  ],
}

const SECRET_SECTION: OptionSection = {
  heading: 'Commands for secret',
  lines: [
    ['set <id> NAME', 'store a value: prompts without echo, or read one line from --stdin'],
    ['--declare', 'with set: add NAME to the entry\'s `secretEnv` first, when it is new'],
    ['unset <id> NAME', 'forget the value (the name stays declared in the entry)'],
    ['ls <id>', 'the declared names, and which of them have a value'],
    ['<id>', 'a server or a job — both declare `secretEnv`'],
  ],
}

const IMPORT_SECTION: OptionSection = {
  heading: 'Options for import',
  lines: [
    ['pm2 <file>', 'a pm2 ecosystem (.json, or .js with --allow-js): each app becomes one entry'],
    ['compose <file>', 'one entry for the stack, running `docker compose -f <file> up`'],
    ['--confirm', 'write the plan; without it nothing is written and a non-interactive run exits 1'],
    ['--dry-run', 'print the plan and write nothing, even with --confirm'],
    ['--allow-js', 'evaluate a .js ecosystem file — it is code, and it runs in this process'],
    ['--env <name>', 'pm2 only: read that env block (pm2 injects `env_<name>`; this reads the one you name)'],
    ['-w, --workspace <id>', 'the workspace to write into (default: the default workspace)'],
    ['--id <id>', 'compose only: the server id (default: the file\'s directory name)'],
    ['--json', 'print the plan and the outcome as one document'],
  ],
}

const DEPLOY_SECTION: OptionSection = {
  heading: 'Options for deploy',
  lines: [
    ['<id>', 'the server whose `deploy` steps to run'],
    ['--no-wait', 'return once the restart was started, without waiting for the server to be healthy'],
    ['-w, --workspace <id>', 'the workspace that owns it (default: the default workspace)'],
    ['--json', 'print one document on stdout'],
  ],
}

const DEPLOY_HOOK_SECTION: OptionSection = {
  heading: 'Options for deploy-hook',
  lines: [
    ['<id>', 'the server a push deploys; alone, says whether its webhook is set up'],
    ['--create', 'set the webhook up, or replace its secret; prints the address and, once, the secret'],
    ['--off', 'end it'],
    ['-y, --yes', 'replace or end without asking'],
    ['-w, --workspace <id>', 'the workspace that owns it (default: the default workspace)'],
    ['--json', 'print one document on stdout'],
  ],
}

const SNOOZE_SECTION: OptionSection = {
  heading: 'Options for snooze',
  lines: [
    ['<id>', 'the server; alone, says whether its alerts are silenced'],
    ['<time>', 'how long: 30m, 2h, 3d (a week at most), or off to hear them again'],
    ['-w, --workspace <id>', 'the workspace that owns it (default: the default workspace)'],
    ['--json', 'print one document on stdout'],
  ],
}

const JOB_SECTION: OptionSection = {
  heading: 'Options for job',
  lines: [
    ['ls', 'what is scheduled: expression, next run, how the last run ended'],
    ['add <id> [--schedule "<cron>"] -- <command> [args…]', 'declare a job; --set/--patch for any other field'],
    ['edit <id> --set <key=value>', 'change any field (--unset, --patch and --dry-run as for edit)'],
    ['rm <id> [--yes]', 'remove it, stopping a run in flight'],
    ['run <id>', 'run it now and wait for the outcome (anything but success exits 1)'],
    ['--detach', 'with run: start it and return at once'],
    ['stop <id>', 'end the run in flight'],
    ['enable|disable <id>', 'switch its schedule on or off'],
    ['runs <id>', 'its recent runs, newest first; also takes <workspace>/<id>'],
    ['log <id>', 'what its runs wrote, newest last; also takes <workspace>/<id>'],
    ['--lines <n>', 'with log: how many lines, 1 to 5000 (default 500)'],
    ['--search <text>', 'with log: only lines containing it, in any case, among the last 5000'],
    ['--run <runId>', 'with runs or log: select one run by id'],
    ['-f, --follow', 'with log: keep printing new lines'],
    ['-w, --workspace <id>', 'the workspace that owns it (default: the panel\'s default workspace)'],
    ['--json', 'print one document on stdout'],
  ],
}

const PROXY_SECTION: OptionSection = {
  heading: 'Commands for proxy',
  lines: [
    ['ls', 'every route: hostname, target, state, and where its certificate stands'],
    ['add <id> --host <name>', 'a new route; needs a target: --server, --url or --panel'],
    ['edit <id>', 'change only the fields given'],
    ['rm <id> [--yes]', 'remove it (asks first)'],
    ['enable|disable <id>', 'serve a route or not, keeping it configured'],
    ['on | off', 'the whole reverse proxy; on also takes settings flags'],
    ['settings', 'change --email <addr|none>, --http-port, --https-port, --staging on|off, --dns01 on|off, --dns01-resolvers <ips|default>'],
    ['status', 'the engine, its ports, DNS-01 state and last error'],
    ['apply | revert [--yes]', 'reload the engine configuration, or revert to the previous applied configuration'],
    ['retry-cert <id>', 'ask the CA again for one route\'s certificate'],
    ['cert ls | set <id> --cert <pem> --key <pem> | rm <id>', 'manage uploaded manual TLS certificates'],
    ['install [--tag <version>]', 'download or update the engine (off first, if it runs)'],
    ['--server <id>', 'forward to a managed server, at the port it declares'],
    ['-w, --workspace <id>', 'the workspace of --server (default: the default workspace)'],
    ['--url <url>', 'forward to an http(s) address outside the panel'],
    ['--panel', 'forward to this control panel (needs authentication and your own secret)'],
    ['--path <prefix>', 'only this path of the host, e.g. /app; / is the whole host'],
    ['--tls <mode>', 'auto (default: a certificate is obtained), off (plain HTTP) or manual (an uploaded pair)'],
    ['--dns-account <ws/acct|auto>', 'add/edit: bind a DDNS account for DNS-01 challenges (or auto to clear)'],
    ['--upstream-skip-verify', 'add/edit: skip TLS verification for an https:// upstream (--no-upstream-skip-verify restores it)'],
    ['--sign-in', 'add/edit: only who signs in with a panel account that has the apps scope (default: everyone)'],
    ['--networks <ranges>', 'add/edit: let these addresses in without a sign-in, e.g. 192.168.1.0/24'],
    ['--open', 'add/edit: everyone again; takes --sign-in and --networks away'],
    ['--json', 'print one document on stdout; `applyError` means saved but not applied, exit 1'],
  ],
}

const HISTORY_SECTION: OptionSection = {
  heading: 'Commands for history',
  lines: [
    ['ls [--limit <n>]', 'the changes to servers, jobs and settings, newest first (default: 20; 200 are kept)'],
    ['ls --server <id> -w <workspace>', 'JSON recovery summary without config values, including other paths in each change'],
    ['undo <id> [--yes]', 'take back what one change set, after asking; later changes to other settings stay'],
    ['-w, --workspace <id>', 'the workspace (default: the default workspace)'],
    ['--panel', 'the panel-wide settings and the reverse proxy instead'],
    ['--json', 'print one document on stdout'],
  ],
}

const EVERYWHERE_SECTION: OptionSection = {
  heading: 'Everywhere',
  lines: [
    ['--home <dir>', 'state directory (default: $HHOSTED_HOME or ~/.home-hosted)'],
    ['--project <dir>', 'base for relative entry paths (default: the current directory)'],
    ['-h, --help', 'this text'],
    ['-v, --version', 'the version'],
  ],
}

const ALIAS_SECTION: OptionSection = {
  heading: 'Alias',
  lines: [
    ['hh', 'the same CLI, on a machine where home-hosted is installed'],
  ],
}

const ENVIRONMENT_SECTION: OptionSection = {
  heading: 'Environment',
  lines: [
    ['HHOSTED_HOME', 'where config, secrets, logs, TLS and backups live'],
    ['HHOSTED_PROJECT', 'base for relative entry paths'],
    ['HHOSTED_SECRET', 'the secret for a non-interactive account create/secret/reset'],
    ['HHOSTED_BACKUP_PASSWORD', 'the password for backup create/restore/password, without a prompt'],
    ['HHOSTED_MIGRATE', '`allow` lets migrate apply without asking, for an unattended run'],
    ['HHOSTED_CLIENT', 'a name for a script or agent, shown beside its changes in the history and audit log'],
    ['HHOSTED_DDNS_SECRET', 'the key DDNS credentials are sealed with'],
    ['GITHUB_TOKEN', 'a GitHub token for ui-switch and ui-update (GH_TOKEN also works)'],
  ],
}

/** The command a typo most likely meant, from `SYNOPSIS`, or null. */
export function suggestCommand(input: string): string | null {
  return nearestWord(input, Object.keys(SYNOPSIS))
}

function renderCommandList(): string {
  const width = Math.max(...Object.values(SYNOPSIS).map(synopsis => synopsis.length))
  return Object.keys(SYNOPSIS)
    .map((name) => {
      const synopsis = SYNOPSIS[name]!
      return `  ${cyan(synopsis)}${' '.repeat(width + 1 - synopsis.length)}   ${SUMMARIES[name]}`
    })
    .join('\n')
}

function renderSection(section: OptionSection): string {
  const lines = section.lines
    .map(([left, right]) => `  ${cyan(left)}${' '.repeat(Math.max(0, OPTION_WIDTH - left.length))}   ${right}`)
    .join('\n')
  return `${heading(section.heading)}\n${lines}`
}

const SHARED_TRAILER = [
  renderSection(EVERYWHERE_SECTION),
  '',
  renderSection(ALIAS_SECTION),
  '',
  renderSection(ENVIRONMENT_SECTION),
  '',
].join('\n')

const SECTIONS: Record<string, OptionSection> = {
  'up': UP_SECTION,
  'down': DOWN_SECTION,
  'discover': { heading: 'Options for discover', lines: [['--json', 'list panels with CLI argument arrays and optional parent launch hints']] },
  'settings': { heading: 'Commands for settings', lines: [
    ['show', 'read panel-wide settings'],
    ['set [key=value] [--set k=v]… [--unset k]…', 'change panel-wide fields, e.g. host.diskUsedPercent=90'],
    ['patch --file <path|->', 'apply a JSON object from a file or stdin'],
    ['tls set --cert <pem> --key <pem>', 'upload the panel\'s own HTTPS certificate and private key'],
    ['tls clear [--yes]', 'remove the panel\'s uploaded HTTPS certificate'],
    ['--json', 'print the API response as JSON'],
  ] },
  'status': STATUS_SECTION,
  'doctor': DOCTOR_SECTION,
  'host': { heading: 'Options for host', lines: [
    ['--metrics', 'print raw Prometheus metrics from /api/metrics'],
    ['--json', 'print live host vitals as JSON'],
  ] },
  'logs': LOGS_SECTION,
  'usage': USAGE_SECTION,
  'backup': BACKUP_SECTION,
  'restart': RESTART_SECTION,
  'start': START_SECTION,
  'stop': SERVER_SECTION,
  'free-port': SERVER_SECTION,
  'account': ACCOUNT_SECTION,
  'setup-temp': SETUP_TEMP_SECTION,
  'mcp': MCP_SECTION,
  'skills': SKILLS_SECTION,
  'migrate': MIGRATE_SECTION,
  'init': INIT_SECTION,
  'ui-switch': UI_SWITCH_SECTION,
  'ui-update': UI_UPDATE_SECTION,
  'service': SERVICE_SECTION,
  'add': ADD_SECTION,
  'ls': LS_SECTION,
  'secret': SECRET_SECTION,
  'import': IMPORT_SECTION,
  'deploy': DEPLOY_SECTION,
  'deploy-hook': DEPLOY_HOOK_SECTION,
  'bulk': { heading: 'Options for bulk', lines: [['--set <key=value>', 'edit persistent, autostart, restart, health or logBufferLines'], ['--if-preview <previewId>', 'with bulk edit --apply: save each server only if its preview still matches'], ['--apply', 'execute the plan, stopping on first failure'], ['--for <duration|off>', 'maintenance: pause alerts, crash retries and health restarts, or resume'], ['--workspace <id>', 'required. Output is always JSON']] },
  'snooze': SNOOZE_SECTION,
  'job': JOB_SECTION,
  'ddns': {
    heading: 'Commands for ddns',
    lines: [
      ['providers', 'list providers and credential fields'],
      ['account <id> --provider <provider> [--label <name>]', 'declare an account. Use --label alone to relabel'],
      ['credentials <id> [--stdin]', 'replace credentials by hidden prompts or JSON on stdin'],
      ['clear-credentials <id> | rm-account <id>', 'forget credentials or remove an unused account and its credentials (confirm with --yes)'],
      ['settings [--ipv4 on|off] [--ipv6 on|off]', 'select address detection for the workspace'],
      ['  --ipv4-url <url> | --ipv6-url <url>', 'custom detector per family, or default for built-in detectors'],
      ['  --interval <seconds> | --ttl <seconds>', 'check interval (minimum 60) and default record TTL'],
      ['add <host> --account <id> [--types A|AAAA|A,AAAA]', 'track a hostname (default A). Enable the required address detection first'],
      ['edit <host> [--match A|AAAA]', 'change an entry. Select separate entries for the same hostname with --match'],
      ['  --types <list> | --account <id>', 'replace the record types or reassign the account'],
      ['  --enabled on|off | --proxied on|off', 'enable updates or provider proxying for this entry'],
      ['  --zone <domain|auto> | --ttl <seconds|default>', 'override or reset the zone and TTL. All entry options work with add too'],
      ['rm <host> [--match A|AAAA] [--yes]', 'stop managing an entry. DNS records stay at the provider'],
      ['on | off', 'start or pause updates for the entire workspace'],
      ['check [--yes]', 'force updates for enabled hostnames even while scheduling is off'],
      ['status', 'show accounts, hostnames and last update results'],
      ['-w <workspace> | --json', 'select workspace or print JSON'],
    ],
  },
  'proxy': PROXY_SECTION,
  'history': HISTORY_SECTION,
  'diagnose': { heading: 'Options for diagnose', lines: [['<id>', 'server id or <workspace>/<id>'], ['--resources', 'include 24h peaks and the resource bucket at the incident'], ['--json', 'print a compact report']] },
  'activity': { heading: 'Options for activity', lines: [['--server <workspace>/<id>', 'filter before limiting, searching the newest 1000 audit records'], ['[--limit <n>]', 'combine audit and recent service events, newest first as JSON']] },
  'notify': {
    heading: 'Commands for notify',
    lines: [
      ['ls', 'list workspace destinations, token status, quiet hours and last send results'],
      ['add <id> --kind telegram|webhook', 'add a destination (--chat-id, --url, --method, --format, --header, --headers-stdin, --enabled on|off, --use-own-settings on|off, --set key=value)'],
      ['edit <id>', 'update a destination (same options as add, plus --clear-headers)'],
      ['rm <id> [--yes]', 'remove a destination and any stored Telegram bot token'],
      ['token <id> [--stdin | --clear [--yes]]', 'store a verified Telegram bot token (hidden prompt or stdin), or clear it'],
      ['detect-chats <id>', 'list chats the destination\'s Telegram bot can see'],
      ['defaults [--set k=v]… [--quiet-hours HH:MM-HH:MM|off]', 'change workspace notification defaults and quiet hours'],
      ['preview', 'render test messages offline without sending'],
      ['test <id> [--chat-id <id>] [--yes]', 'send a live test notification to a saved destination'],
      ['-w, --workspace <id> | --json', 'select workspace or print JSON'],
    ],
  },
  'clone': { heading: 'Options for clone', lines: [['--port <n|none>', 'required, choose a new port or none'], ['--apply', 'create disabled after previewing the plan']] },
  'show': EDIT_SECTION,
  'edit': EDIT_SECTION,
  'rm': EDIT_SECTION,
  'workspace': WORKSPACE_SECTION,
}

/** The full reference, built from `SECTIONS` so a command cannot be listed without its options. */
const USAGE = [
  dim(HEADER),
  '',
  heading('Usage'),
  renderCommandList(),
  '',
  ...[...new Set(Object.keys(SYNOPSIS).map(name => SECTIONS[name]).filter(section => section !== undefined))]
    .flatMap(section => [renderSection(section), '']),
  SHARED_TRAILER,
].join('\n')

export function commandHelp(command: string): string {
  const synopsis = SYNOPSIS[command]
  if (synopsis === undefined)
    return USAGE

  const section = SECTIONS[command]
  const options = section === undefined
    ? dim('no options')
    : [renderSection(section), ...(command === 'restart' ? ['', renderSection(UP_SECTION)] : [])].join('\n')

  return [
    dim(HEADER),
    '',
    cyan(synopsis),
    '',
    options,
    '',
    dim('`home-hosted --help` lists every command, the options every command takes, and the environment'),
    '',
  ].join('\n')
}

/** Lazy imports, so a command's `#src` modules load only after `applyDirFlags()`. */
const COMMANDS = {
  'up': () => import('#src/cli/up').then(module => module.upCommand(CLI_ENTRY)),
  'down': () => import('#src/cli/down').then(module => module.downCommand),
  'restart': () => import('#src/cli/restart').then(module => module.restartCommand(CLI_ENTRY)),
  'discover': () => import('#src/cli/discover').then(module => module.discoverCommand),
  'settings': () => import('#src/cli/settings').then(module => module.settingsCommand),
  'status': () => import('#src/cli/status').then(module => module.statusCommand),
  'doctor': () => import('#src/cli/doctor').then(module => module.doctorCommand),
  'host': () => import('#src/cli/host').then(module => module.hostCommand),
  'logs': () => import('#src/cli/logs').then(module => module.logsCommand),
  'usage': () => import('#src/cli/usage').then(module => module.usageCommand),
  'start': () => import('#src/cli/server').then(module => module.startCommand),
  'stop': () => import('#src/cli/server').then(module => module.stopCommand),
  'free-port': () => import('#src/cli/server').then(module => module.freePortCommand),
  'account': () => import('#src/cli/account').then(module => module.accountCommand),
  'setup-temp': () => import('#src/cli/setup-temp').then(module => module.setupTempCommand),
  'mcp': () => import('#src/cli/mcp').then(module => module.mcpCommand),
  'skills': () => import('#src/cli/skills').then(module => module.skillsCommand),
  'migrate': () => import('#src/cli/migrate').then(module => module.migrateCommand),
  'init': () => import('#src/cli/init').then(module => module.initCommand),
  'ui-switch': () => import('#src/cli/ui-switch').then(module => module.uiSwitchCommand),
  'ui-update': () => import('#src/cli/ui-update').then(module => module.uiUpdateCommand),
  'ui-revert': () => import('#src/cli/ui-revert').then(module => module.uiRevertCommand),
  'backup': () => import('#src/cli/backup').then(module => module.backupCommand),
  'service': () => import('#src/cli/service').then(module => module.serviceCommand(CLI_ENTRY)),
  'add': () => import('#src/cli/add').then(module => module.addCommand),
  'ls': () => import('#src/cli/ls').then(module => module.lsCommand),
  'secret': () => import('#src/cli/secret').then(module => module.secretCommand),
  'import': () => import('#src/cli/import').then(module => module.importCommand),
  'deploy': () => import('#src/cli/run-deploy').then(module => module.deployCommand),
  'bulk': () => import('#src/cli/bulk').then(module => module.bulkCommand),
  'snooze': () => import('#src/cli/snooze').then(module => module.snoozeCommand),
  'deploy-hook': () => import('#src/cli/deploy-hook').then(module => module.deployHookCommand),
  'job': () => import('#src/cli/job').then(module => module.jobCommand),
  'ddns': () => import('#src/cli/ddns').then(module => module.ddnsCommand),
  'proxy': () => import('#src/cli/proxy').then(module => module.proxyCommand),
  'history': () => import('#src/cli/history').then(module => module.historyCommand),
  'diagnose': () => import('#src/cli/server-config').then(module => module.diagnoseCommand),
  'activity': () => import('#src/cli/inspect').then(module => module.activityCommand),
  'notify': () => import('#src/cli/notify').then(module => module.notifyCommand),
  'clone': () => import('#src/cli/inspect').then(module => module.cloneCommand),
  'show': () => import('#src/cli/server-config').then(module => module.showCommand),
  'edit': () => import('#src/cli/server-config').then(module => module.editCommand),
  'rm': () => import('#src/cli/server-config').then(module => module.rmCommand),
  'workspace': () => import('#src/cli/workspace').then(module => module.workspaceCommand),
} satisfies SubCommandsDef

const rootCommand = defineCommand({
  meta: {
    name: 'home-hosted',
    version: appVersion(),
    description: 'a control panel for the processes on your home server',
  },
  subCommands: COMMANDS,
})

const commandNames = Object.keys(COMMANDS)

/** `engines` is advisory (`npx` ignores it), so the floor is checked first, with no `#src` import. */
function assertNodeFloor(): void {
  if (process.versions.bun)
    return
  const required = 24
  const found = Number(process.versions.node.split('.')[0])
  if (Number.isFinite(found) && found >= required)
    return
  // Not "home-hosted <word>": the command-hint guards in tests would read that as a command.
  process.stderr.write(
    `This CLI needs Node ${required} or newer, and this is Node ${process.versions.node}.\n`
    + `  install a newer one (https://nodejs.org), then run the command again.\n`,
  )
  process.exit(1)
}

async function main(): Promise<void> {
  assertNodeFloor()

  // An unhandled EPIPE (`| head -1`) would print a stack trace and exit 1.
  treatClosedReaderAsDone()

  const dirFlags = extractDirFlags(process.argv.slice(2))
  if (dirFlags.error !== undefined)
    fail(dirFlags.error)
  applyDirFlags(dirFlags)

  // The nanny is spawned by the panel, never typed, so it bypasses the curated surface.
  if (dirFlags.rest[0] === NANNY_COMMAND) {
    const { nannyCommand } = await import('#src/cli/nanny')
    try {
      await runCommand(nannyCommand, { rawArgs: dirFlags.rest })
    }
    catch (error) {
      fail(errorMessage(error))
    }
    return
  }

  const invocation = resolveInvocation(dirFlags.rest, commandNames)

  if (invocation.kind === 'help') {
    process.stdout.write(invocation.command === undefined ? USAGE : commandHelp(invocation.command))
    return
  }
  if (invocation.kind === 'version') {
    process.stdout.write(`${appVersion()}\n`)
    return
  }
  if (invocation.kind === 'unknown') {
    if (invocation.command === 'token')
      fail(`\`token\` is gone: a script uses an account — \`${invokedAs()} account create <id> --scope read\`, then \`account ls\` and \`account revoke <id>\``)
    const suggestion = suggestCommand(invocation.command)
    process.stderr.write(`unknown command: ${invocation.command}\n`)
    if (suggestion !== null)
      process.stderr.write(`did you mean \`${suggestion}\`?\n`)
    process.stderr.write(`${dim('`home-hosted --help` lists commands')}\n`)
    process.exit(1)
  }

  const { ensureLayout } = await import('#src/config/layout')
  ensureLayout()

  // citty parses permissively, so a mistyped flag is checked against `flagTarget` (a group declares its
  // flags on its subcommands).
  const command = await COMMANDS[invocation.argv[0]! as keyof typeof COMMANDS]()
  const target = await flagTarget(invocation.argv.slice(1), command as CommandShape)
  const problem = rejectUnknownFlags(target.argsFor, target.args)
  if (problem !== null)
    fail(problem)

  // `up` can become the panel itself, whose requests say who asked.
  if (invocation.argv[0] !== 'up') {
    const [{ recordAsCli }, { clientLabelFromEnv }] = await Promise.all([import('#src/config/change-log'), import('#src/shared/client-label')])
    recordAsCli(clientLabelFromEnv(process.env))
  }

  // `runCommand`, not `runMain`: `runMain` prints its own usage and error, bypassing `fail()`.
  try {
    await runCommand(rootCommand, { rawArgs: invocation.argv })
  }
  catch (error) {
    // citty's own wording for a group's unknown subcommand (`account bogus`), coloured whatever the stream.
    if ((error as { code?: string } | null)?.code === 'E_UNKNOWN_COMMAND') {
      // eslint-disable-next-line no-control-regex
      const word = errorMessage(error).replace(/\u001B\[[0-9;]*m/g, '').replace(/^Unknown command /, '')
      fail(`unknown ${invocation.argv[0]} command: ${word} — \`home-hosted ${invocation.argv[0]} --help\` lists them`)
    }
    fail(errorMessage(error))
  }
}

void main().catch((error: unknown) => {
  fail(errorMessage(error))
})
