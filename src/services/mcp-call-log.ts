/**
 * Every tool call the panel answers, one JSON object per line, under `.hh/.logs/mcp-calls.ndjson`.
 *
 * It answers what the panel could not: *what did that agent actually do?* A tool call is the only
 * point where the panel sees an agent's intent — a 403 leaves no history event, and a history event
 * does not say which credential caused it. So the record is deliberately thin: who, which tool, what
 * it named, how it ended. Never the arguments, the response, or anything a tool was told.
 *
 * Appended, never rewritten, and it cannot fail a call: a log that turned a successful restart into an
 * error would be worse than a missing line.
 */
import fs from 'node:fs'
import path from 'node:path'
import { rotateLog } from '#src/helpers/daemon-log'

/** How one call ended. `ok` ran, `error` was the tool's own `isError` answer, `refused` a JSON-RPC error. */
export type McpCallOutcome = 'ok' | 'error' | 'refused'

export interface McpCallRecord {
  /** ISO timestamp, so a person can read the file without converting epoch numbers. */
  at: string
  /** How the caller reached the panel: a bearer credential, a signed-in browser (`cookie`), this machine's CLI channel, or no auth at all. */
  via: 'token' | 'cookie' | 'local' | 'unarmed'
  /** The account id, when the caller had one. Never the secret, never the hash. */
  account?: string
  tool: string
  workspace?: string
  /** The id the call named: a server's or a job's. */
  id?: string
  outcome: McpCallOutcome
  /** The API's stable code (`PORT_IN_USE`, `TOKEN_SCOPE`, …), when there was one. */
  code?: string
  durationMs: number
}

/** Characters a validated identifier may carry, so a record cannot smuggle text a reader trusts. */
const SAFE_ID = /^[\w.-]{1,64}$/

/**
 * Shapes this log must never persist, even inside a legal identifier: an account secret is
 * `hh_` + base64url (`generateAccountSecret`), a bearer pair is `id:hh_…`, and both fit `SAFE_ID`. An
 * agent that passes its own credential where an id belongs would otherwise write it to disk.
 */
const CREDENTIAL_SHAPED = /^hh_|hh_[\w-]{16,}|^[a-z0-9-]+:hh_/i

function safe(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_ID.test(value) && !CREDENTIAL_SHAPED.test(value) ? value : undefined
}

/** One line, keys in a fixed order. `undefined` fields are absent rather than `null`. */
export function formatCall(record: McpCallRecord): string {
  const line: Record<string, unknown> = { at: record.at, via: record.via }
  if (record.account !== undefined)
    line.account = record.account
  line.tool = record.tool
  if (record.workspace !== undefined)
    line.workspace = record.workspace
  if (record.id !== undefined)
    line.id = record.id
  line.outcome = record.outcome
  if (record.code !== undefined)
    line.code = record.code
  line.durationMs = record.durationMs
  return `${JSON.stringify(line)}\n`
}

export interface McpCallLogOptions {
  file: string
  /** Injected so a test writes to a temp file and a failure is observable. */
  onError?: (error: unknown) => void
}

export class McpCallLog {
  constructor(private readonly options: McpCallLogOptions) {}

  append(record: Omit<McpCallRecord, 'at' | 'durationMs'> & { durationMs: number, at?: string }): void {
    const full: McpCallRecord = {
      ...record,
      at: record.at ?? new Date().toISOString(),
      account: safe(record.account),
      workspace: safe(record.workspace),
      id: safe(record.id),
      code: safe(record.code),
    }
    try {
      fs.mkdirSync(path.dirname(this.options.file), { recursive: true, mode: 0o700 })
      rotateLog(this.options.file)
      fs.appendFileSync(this.options.file, formatCall(full), { encoding: 'utf8', mode: 0o600 })
    }
    catch (error) {
      this.options.onError?.(error)
    }
  }
}
