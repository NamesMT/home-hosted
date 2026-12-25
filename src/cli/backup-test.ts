import type { BackupTest } from '#src/shared/contracts'
import path from 'node:path'
import process from 'node:process'
import { bold, dim, exitOnSignals, fail, green, invocation, paint, printJson, promptHidden } from '#src/cli/io'
import { formatBytes } from '#src/shared/ui-format'

/**
 * `backup test`: a trial restore, always done by this process. It changes nothing, so a running panel
 * need not be asked.
 */
export async function runBackupTest(options: { name?: string, from?: string, password?: string, json: boolean }): Promise<void> {
  const { service } = (await import('#src/cli/backup-offline')).createOfflineBackup()
  await service.warm()
  exitOnSignals()
  const archive = options.from ?? service.resolve(options.name ?? '')
  if (archive === null)
    fail(`no backup named "${options.name}" in ${service.directory} — \`${invocation()} backup list\` shows them; --from <path> tests a file elsewhere`)
  const label = path.basename(archive)

  let result = await service.test(archive, options.password)
  if (result.needsPassword && options.password === undefined && !options.json && process.stdin.isTTY === true)
    result = await service.test(archive, await promptHidden(`Password for ${label}: `))

  if (options.json)
    printJson({ action: 'test', name: label, ...result })
  else
    print(label, result)
  if (!result.ok)
    process.exitCode = 1
}

function print(label: string, { ok, needsPassword, restored, problems, notes, missing }: BackupTest): void {
  const out = (line: string): void => void process.stdout.write(`${line}\n`)
  if (needsPassword) {
    out(`${paint('31', 'not tested')} — ${problems.join('; ')}; set HHOSTED_BACKUP_PASSWORD, or run it at a terminal to be asked`)
    return
  }
  // A secret is a part of its file's row.
  const rows = restored.filter(item => !restored.some(other => item.id.startsWith(`${other.id}:`)))
  if (rows.length > 0) {
    out(`${bold('Restored')} from ${label} into a temporary folder, now removed`)
    for (const item of rows)
      out(`  ${item.label}${item.files === undefined ? '' : dim(`  ${item.files} ${item.files === 1 ? 'file' : 'files'}, ${formatBytes(item.bytes ?? 0)}`)}`)
  }
  for (const problem of problems)
    out(`  ${paint('31', '✗')} ${problem}`)
  for (const note of notes)
    out(`  ${dim('!')} ${note}`)
  if (missing.length > 0) {
    out(`${bold('Not in this archive')}, though this machine has it now`)
    for (const item of missing)
      out(`  ${item.label} ${dim(item.id)}`)
  }
  if (!ok)
    out(`${paint('31', 'failed')} — not everything in this archive can be restored`)
  else
    out(`${green('ok')} — everything in this archive can be restored${missing.length === 0 ? ', and nothing of this machine is missing' : ''}`)
}
