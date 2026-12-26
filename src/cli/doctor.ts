import process from 'node:process'
import { defineCommand } from 'citty'
import { runChecks } from '#src/cli/doctor/finding'
import { doctorChecks } from '#src/cli/doctor/gather'
import { renderReport } from '#src/cli/doctor/print'
import { dim, printJson } from '#src/cli/io'
import { dataRoot } from '#src/helpers/paths'
import { appVersion } from '#src/helpers/version'

/** `doctor` — every check, what is wrong and what fixes it. It only reads. */

/** The checks run together, so this is close to the longest the command takes. */
const CHECK_TIMEOUT_MS = 4500

export const doctorCommand = defineCommand({
  meta: { name: 'doctor' },
  args: {
    all: { type: 'boolean', description: 'show the checks that passed too' },
    json: { type: 'boolean', description: 'print machine-readable JSON' },
  },
  run: async ({ args }) => {
    const findings = await runChecks(doctorChecks(), CHECK_TIMEOUT_MS)
    const ok = findings.every(finding => finding.status !== 'problem')
    if (args.json === true)
      printJson({ ok, checks: findings })
    else
      process.stdout.write(`${dim(`home-hosted ${appVersion()} · ${dataRoot}`)}\n\n${renderReport(findings, args.all === true)}`)
    if (!ok)
      process.exitCode = 1
  },
})
