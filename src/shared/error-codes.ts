/**
 * Every error code this API can answer — a code is contract, so a script can branch on it. A map, not
 * a runtime constraint: `test/shared/error-codes.test.ts` fails on a literal `code:` in `src/` missing
 * here. `pnpm run docs:api` lists them in `docs/API_REFERENCE.md`.
 */

export interface ErrorCodeSpec {
  /** A code with several statuses names them in `meaning`, most likely first. */
  status: number
  meaning: string
}

/** Ordered by area, not alphabetically. */
export const ERROR_CODES = {
  // ── Input and routing ────────────────────────────────────────────────────────────────────────────
  INVALID_INPUT: { status: 400, meaning: 'the body, query or path did not validate; `detail` lists the fields' },
  ID_MISMATCH: { status: 400, meaning: 'a `PUT` body\'s `id` does not match the path id' },
  NOT_FOUND: { status: 404, meaning: 'no route matches this method and path' },
  PAYLOAD_TOO_LARGE: { status: 413, meaning: 'the request body was larger than the panel accepts (1 MB, or the route\'s own ceiling for an upload)' },
  LENGTH_REQUIRED: { status: 411, meaning: 'the request body was chunked, so its size could not be checked before reading it — send a `Content-Length`' },
  INTERNAL_ERROR: { status: 500, meaning: 'a failure with no more specific code; the panel logged it' },
  DETAILED_ERROR: { status: 500, meaning: 'a `DetailedError` thrown without a code — a bug in the panel' },
  HTTP_EXCEPTION: { status: 500, meaning: 'a refusal from the HTTP framework itself (an unsupported media type, say); the status line carries its real status' },

  // ── Authentication and exposure ──────────────────────────────────────────────────────────────────
  AUTH_REQUIRED: { status: 401, meaning: 'no valid session or token; show the login screen' },
  AUTH_UNARMED: { status: 401, meaning: 'authentication is on but no password is set, and the caller is not this machine' },
  AUTH_DISABLED_REMOTE: { status: 401, meaning: 'authentication is off and the caller is not this machine (a proxy counts)' },
  LOGIN_FAILED: { status: 401, meaning: 'a sign-in failed: wrong id or secret (401), or no account can sign in yet (409)' },
  SECOND_STEP_REQUIRED: { status: 401, meaning: 'the id and secret were right, and this account also needs a code: sign in again with `code`' },
  PROGRAM_ACCOUNT: { status: 409, meaning: 'the shared account for agents cannot have two-step sign-in: its secret has to work alone' },
  TWO_STEP_ON: { status: 409, meaning: 'two-step sign-in is on for this account already' },
  SECOND_STEP_WRONG: { status: 401, meaning: 'the code is wrong, was used before or has expired' },
  LOGIN_THROTTLED: { status: 429, meaning: 'too many failed sign-ins; wait for `Retry-After` (also `detail.retryAfterMs`) — this used to be `LOGIN_FAILED` with a 429' },
  SESSION_REQUIRED: { status: 403, meaning: 'this operation needs a signed-in session, not a bearer credential (this machine passes while authentication is off or has no account)' },
  TOKEN_SCOPE: { status: 403, meaning: 'the account\'s scopes do not cover this route, or its workspace or server limit excludes it; `detail` names what it needed and what it holds' },
  CURRENT_PASSWORD_WRONG: { status: 401, meaning: '`currentSecret` was incorrect (the code keeps its older name)' },
  EXPOSED_WITHOUT_PASSWORD: { status: 400, meaning: 'this would expose the panel with authentication off or no password' },
  EXPOSURE_BLOCKED: { status: 400, meaning: 'the listener change would expose the panel without auth and a custom secret' },
  PROXY_EXPOSURE_BLOCKED: { status: 400, meaning: 'a proxy route to the panel would expose it without auth and a custom secret' },
  CROSS_ORIGIN: { status: 403, meaning: 'a cookie-authenticated write from another origin' },
  HOST_NOT_ALLOWED: { status: 421, meaning: 'the `Host` header names a host this panel does not answer to' },
  INVALID_TOKEN: { status: 403, meaning: 'the local `/_hh` token does not match `run.json`' },
  METHOD_NOT_ALLOWED: { status: 405, meaning: '`/api/mcp` answers POST only: it opens no stream and keeps no session' },
  NOT_LOOPBACK: { status: 403, meaning: 'this local-only operation was called from another machine' },

  // ── Configuration ────────────────────────────────────────────────────────────────────────────────
  INVALID_SETTINGS: { status: 400, meaning: 'the settings patch was rejected by the store' },
  CONFIG_CHANGED_ON_DISK: { status: 409, meaning: 'the config file was edited since the panel read it; it reloads, so retry' },
  UNKNOWN_CHANGE: { status: 404, meaning: 'no config change has that id; only the last 200 of each history are kept' },
  STALE_PREVIEW: { status: 409, meaning: 'the edit or target differs from the preview. Preview again before confirming' },
  CHANGED_SINCE: { status: 409, meaning: 'the setting an undo would put back changed again since; `detail.paths` names it' },
  NOTHING_TO_UNDO: { status: 409, meaning: 'the change set nothing the panel uses: the order of entries, an unknown key, or a value that is the default anyway' },
  ROUTES_CHANGED: { status: 409, meaning: 'the proxy\'s routes are no longer the ones `?ifRoutes=` names; read them again' },
  UNKNOWN_WORKSPACE: { status: 404, meaning: '`?workspace=` names no workspace this panel has' },
  SERVER_EXISTS: { status: 409, meaning: 'a server with this id already exists in the workspace' },
  INVALID_SERVER: { status: 400, meaning: 'the store refused the entry as written; the message names the field' },
  WORKSPACE_EXISTS: { status: 409, meaning: 'a workspace with that id already exists' },
  INVALID_WORKSPACE: { status: 400, meaning: 'the workspace registry refused the change (a bad id or label, or removing the only workspace)' },
  BODY_INCOMPLETE: { status: 400, meaning: 'the connection ended before the whole request body arrived; send it again' },
  HOOK_REFUSED: { status: 401, meaning: 'a push webhook\'s signature is wrong, or the server has no webhook. Paste the secret again, or replace it' },
  NO_DEPLOY: { status: 400, meaning: 'this server has no deploy steps — nothing to run. Add a `deploy` block to its entry' },
  DEPLOY_RUNNING: { status: 409, meaning: 'a deploy is already running for this server; wait for it, or stop the server to cancel it' },
  DEPLOY_UNHEALTHY: { status: 409, meaning: 'the deploy steps succeeded but the restarted server did not come up, so its `deploy.undo` steps ran; the message says how that went' },
  DEPLOY_FAILED: { status: 409, meaning: 'a deploy step failed — the previous process is still running; `detail` describes the step' },
  ACCOUNT_EXISTS: { status: 409, meaning: 'an account with that id already exists — ids are what a login is keyed on, so two cannot share one' },
  UNKNOWN_JOB: { status: 404, meaning: 'no job has that id in this workspace' },
  JOB_EXISTS: { status: 409, meaning: 'a job with that id already exists — the id names its log and its history, so two would interleave output that cannot be untangled' },
  UNKNOWN_JOB_RUN: { status: 404, meaning: 'that job has no run with this id — only its last 50 runs are kept' },
  NO_RETAINED_FAILURE: { status: 404, meaning: 'that job has no retained failed, timed-out or spawn-error run in its history' },
  JOB_RUNNING: { status: 409, meaning: 'that job is already running; a second copy is refused rather than queued behind the first' },
  INVALID_JOB: { status: 400, meaning: 'the job would not be runnable — the message names the field and the fix (usually a cron expression that does not parse)' },
  INVALID_CONFIG: { status: 400, meaning: 'the jobs file could not be read, or is not a jobs file — it was left untouched so a hand-edit is not lost' },
  UNKNOWN_ACCOUNT: { status: 404, meaning: 'no account has that id' },
  CANNOT_REVOKE_SELF: { status: 400, meaning: 'that is the account making the request — sign in as another one to revoke it, or the caller signs itself out mid-action' },
  LAST_ACCOUNT: { status: 400, meaning: 'that is the last account that can sign in; revoking it would leave the panel with no way in' },
  LAST_ADMIN: { status: 400, meaning: 'that is the last enabled account with `admin`; taking it away would leave no one able to manage accounts from the panel' },

  // ── Server lifecycle ─────────────────────────────────────────────────────────────────────────────
  UNKNOWN_SERVER: { status: 404, meaning: 'no server has that id in the workspace' },
  SERVER_DISABLED: { status: 409, meaning: 'the entry is switched off (`enabled: false`)' },
  SERVER_BUSY: { status: 409, meaning: 'a stop, or the same action, is already in flight' },
  PORT_IN_USE: { status: 409, meaning: 'the port asked for is held: an entry\'s that could not be freed, or a new one for the panel' },
  FREE_PORT_FAILED: { status: 409, meaning: 'the entry\'s port could not be freed: nothing holds it, or the holder is supervised by this panel' },
  DEPENDENCY_FAILED: { status: 409, meaning: 'an entry in `dependsOn` could not be started' },
  ACTION_FAILED: { status: 409, meaning: 'a lifecycle refusal none of the more specific codes describes' },
  UNKNOWN_ORPHAN: { status: 404, meaning: 'no orphaned process is running under that id' },
  ORPHAN_SURVIVED: { status: 409, meaning: 'an orphaned process ignored the stop' },
  UNKNOWN_LOG_FILE: { status: 404, meaning: 'that file is not one of this entry\'s log rotations' },
  CURSOR_OUT_OF_RANGE: { status: 400, meaning: 'an `?after=`/`?before=` log cursor is older than the lines this route reads; download the log file for the full history' },

  // ── Reverse proxy ────────────────────────────────────────────────────────────────────────────────
  INVALID_PROXY: { status: 400, meaning: 'the proxy configuration failed validation; `detail` lists the problems' },
  PROXY_DISABLED: { status: 400, meaning: 'the reverse proxy is switched off' },
  SERVER_ASLEEP: { status: 503, meaning: 'the app behind this hostname was asleep and is starting; `Retry-After` says when to ask again' },
  PROXY_ROUTE_EXISTS: { status: 409, meaning: 'a proxy route with that id exists already' },
  PROXY_ROUTE_UNKNOWN: { status: 404, meaning: 'no proxy route has that id' },
  PROXY_CERT_NOT_MANAGED: { status: 400, meaning: 'that host is not one a CA issues for, so there is no certificate to retry' },
  PROXY_CERT_RETRY_LAST_ROUTE: { status: 409, meaning: 'that is the only route on its name; the certificate could not be dropped for a retry' },
  PROXY_TLS_IN_USE: { status: 400, meaning: 'that certificate is still used by a route' },
  PROXY_PORT_IN_USE: { status: 409, meaning: 'a proxy port is held by something else; `detail.holders` names them' },
  PROXY_CONFIG_REJECTED: { status: 400, meaning: 'the engine refused the generated configuration' },
  PROXY_NO_PREVIOUS: { status: 400, meaning: 'there is no earlier engine configuration to revert to' },
  PROXY_NO_ADMIN_PORT: { status: 500, meaning: 'no free loopback port was found for the engine admin endpoint' },
  INVALID_CERTIFICATE: { status: 400, meaning: 'an uploaded PEM pair was rejected' },
  UNKNOWN_ENGINE: { status: 500, meaning: 'the configured proxy engine name is not one this panel implements' },
  ENGINE_MISSING: { status: 400, meaning: 'the proxy engine is not installed yet' },
  ENGINE_NOT_RUNNING: { status: 400, meaning: 'the proxy engine is not running' },
  ENGINE_NOT_READY: { status: 502, meaning: 'the engine started but never answered on its admin endpoint' },
  ENGINE_UNREACHABLE: { status: 502, meaning: 'the engine admin endpoint did not answer' },
  ENGINE_ALREADY_RUNNING: { status: 409, meaning: 'an engine is running whose admin endpoint the panel does not know' },
  ENGINE_BUSY: { status: 409, meaning: 'the engine is running, so it cannot be replaced' },
  ENGINE_INTEGRITY: { status: 409, meaning: 'the installed engine binary is not the one the panel downloaded' },
  ENGINE_MODULE_NOT_INSTALLED: { status: 400, meaning: 'the engine module is not available in this install' },
  ENGINE_DOWNLOAD_FAILED: { status: 502, meaning: 'the engine download or its verification failed' },
  ENGINE_DOWNLOAD_UNTRUSTED: { status: 502, meaning: 'the engine download did not come from where it should' },
  INVALID_ENGINE_VERSION: { status: 400, meaning: 'that is not a version of this engine' },
  UNSUPPORTED_PLATFORM: { status: 400, meaning: 'the engine has no build for this platform/architecture' },

  // ── Backups and restore ──────────────────────────────────────────────────────────────────────────
  BACKUP_FAILED: { status: 400, meaning: 'the archive could not be written' },
  BACKUP_NOT_FOUND: { status: 404, meaning: 'no archive has that name' },
  OFFSITE_UNAVAILABLE: { status: 409, meaning: 'off-site copies are switched off, or that archive is already being copied' },
  BACKUP_PASSWORD_IN_USE: { status: 409, meaning: 'automatic backups are encrypted with that password; switch the encryption off first' },
  MISSING_ARCHIVE: { status: 400, meaning: 'a restore needs a backup name or an uploaded file' },
  INVALID_INCLUDE: { status: 400, meaning: 'an upload\'s `include` field is not a JSON array of item ids' },
  INVALID_EXCLUDE: { status: 400, meaning: 'an upload\'s `exclude` field is not a JSON array of item ids' },
  MISSING_FILE: { status: 400, meaning: 'the multipart body carried no `file` field' },
  MISSING_NAME: { status: 400, meaning: 'a restore needs `name` (or `from`)' },
  NAME_AND_FROM: { status: 400, meaning: 'a restore takes `name` or `from`, not both' },
  FROM_NOT_ABSOLUTE: { status: 400, meaning: '`from` must be an absolute path' },
  RESTORE_FAILED: { status: 400, meaning: 'the restore plan could not be applied; `detail` names the items' },
  RESTORE_IN_PROGRESS: { status: 409, meaning: 'a restore is already running' },
  INVALID_UI: { status: 400, meaning: 'the uploaded UI zip was rejected' },
  UPLOAD_TOO_LARGE: { status: 413, meaning: 'the upload is larger than the limit' },
  CONFIG_COPY_CONFLICT: { status: 400, meaning: 'a directory could not be copied over a non-directory (this used to leak the Node code `ERR_FS_CP_DIR_TO_NON_DIR`)' },

  // ── Notifications, DDNS and the temperature bridge ──────────────────────────────────────────────
  TELEGRAM_TOKEN_REJECTED: { status: 400, meaning: 'Telegram did not accept the bot token' },
  TELEGRAM_LIST_FAILED: { status: 400, meaning: 'listing chats from Telegram failed' },
  TELEGRAM_SEND_FAILED: { status: 400, meaning: 'the test message could not be delivered through Telegram' },
  WEBHOOK_SEND_FAILED: { status: 400, meaning: 'the test webhook could not be delivered' },
  UNKNOWN_DESTINATION: { status: 404, meaning: 'no notification destination has that id in this workspace' },
  DDNS_CHANGED: { status: 409, meaning: 'the workspace DDNS configuration changed since it was read' },
  INVALID_DDNS: { status: 400, meaning: 'the DDNS configuration failed validation; `detail` lists the problems' },
  INVALID_DDNS_CREDENTIALS: { status: 400, meaning: 'the DDNS account credentials were rejected by their provider' },
  UNKNOWN_DDNS_PROVIDER: { status: 400, meaning: 'no DDNS provider has that id' },
  NOT_WSL: { status: 400, meaning: 'the temperature bridge is WSL2-only' },
  WINDOWS_DRIVE_MISSING: { status: 400, meaning: 'the Windows drive is not mounted where the helper must be written' },
  SCRIPT_WRITE_FAILED: { status: 400, meaning: 'the temperature helper could not be written' },
  LIBRARY_INSTALL_FAILED: { status: 400, meaning: 'LibreHardwareMonitor could not be installed' },
} as const satisfies Record<string, ErrorCodeSpec>

type ErrorCode = keyof typeof ERROR_CODES

export function statusOfCode(code: string): number | null {
  return code in ERROR_CODES ? ERROR_CODES[code as ErrorCode].status : null
}
