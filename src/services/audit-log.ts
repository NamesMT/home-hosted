/**
 * Every change someone asked for, one JSON object per line, under `.hh/.logs/audit.ndjson`: over the
 * API, the CLI and MCP alike, whether it worked or was refused.
 *
 * It names the action, its target, who asked and how it ended. Never a value: of a body only the names
 * of the fields it changed are kept. What the panel does by itself (a retry, autostart) is in a
 * server's history instead. Appended, and it cannot fail the action it records.
 */
import type { ActionOrigin } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { rotateLog } from '#src/helpers/daemon-log'
import { ensureStateDir } from '#src/helpers/paths'
import { safeId } from '#src/services/mcp-call-log'

export interface AuditRecord extends ActionOrigin {
  /** ISO timestamp of the request, not of its end. */
  at: string
  /** `POST /api/servers/:id/start`, or `cli account create` for a command that writes the files itself. */
  action: string
  workspace?: string
  id?: string
  /** Names of the fields a change set, never their values. */
  fields?: string[]
  outcome: 'ok' | 'refused' | 'failed'
  status?: number
  code?: string
  durationMs?: number
}

export class AuditLog {
  constructor(private readonly options: { file: string, onError?: (error: unknown) => void }) {}

  append(record: Omit<AuditRecord, 'at'> & { at?: string }): void {
    const { actor, via, account, client, action, workspace, id, fields, outcome, status, code, durationMs } = record
    // A fixed key order; an absent value is absent, not null.
    const line = JSON.stringify({
      at: record.at ?? new Date().toISOString(),
      actor,
      via,
      account: safeId(account),
      client: safeId(client),
      action,
      workspace: safeId(workspace),
      id: safeId(id),
      fields: fields?.filter(field => safeId(field) !== undefined).slice(0, 20),
      outcome,
      status,
      code: safeId(code),
      durationMs,
    })
    try {
      ensureStateDir(path.dirname(this.options.file), 0o700)
      rotateLog(this.options.file)
      fs.appendFileSync(this.options.file, `${line}\n`, { encoding: 'utf8', mode: 0o600 })
    }
    catch (error) {
      this.options.onError?.(error)
    }
  }

  /** Newest first. Reads the rotated file only when the current one is too short. */
  recent(limit: number): AuditRecord[] {
    const found: AuditRecord[] = []
    for (const file of [this.options.file, `${this.options.file}.1`]) {
      let text: string
      try {
        text = fs.readFileSync(file, 'utf8')
      }
      catch {
        continue
      }
      for (const line of text.split('\n').reverse()) {
        if (found.length >= limit)
          return found
        try {
          const parsed = JSON.parse(line) as AuditRecord | null
          if (typeof parsed?.at === 'string' && typeof parsed.action === 'string')
            found.push(parsed)
        }
        catch {
          // The empty last line, or one torn by a crash.
        }
      }
    }
    return found
  }
}
