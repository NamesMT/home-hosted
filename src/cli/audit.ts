import process from 'node:process'
import { clientLabelFromEnv } from '#src/shared/client-label'

/** Records a change the CLI made to the files itself; one made through a running panel is recorded there. */
export async function auditCli(action: string, target: { workspace?: string, id?: string, fields?: string[], outcome?: 'failed' } = {}): Promise<void> {
  const { AuditLog } = await import('#src/services/audit-log')
  const { auditLogPath } = await import('#src/helpers/paths')
  const client = clientLabelFromEnv(process.env)
  new AuditLog({ file: auditLogPath }).append({
    actor: client === undefined ? 'user' : 'agent',
    via: 'cli',
    ...(client === undefined ? {} : { client }),
    action: `cli ${action}`,
    outcome: 'ok',
    ...target,
  })
}
