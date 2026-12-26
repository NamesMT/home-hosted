import type { Finding } from '#src/cli/doctor/finding'
import type { DdnsStatus } from '#src/shared/contracts'
import { passed, problem, safeText, unchecked } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'

/** `status` is the running panel's view of a workspace with dynamic DNS on; absent with no panel to ask. */
export function ddnsFindings(workspaces: ReadonlyArray<{ id: string, status?: DdnsStatus }>): Finding[] {
  const findings = workspaces.flatMap(({ id, status }): Finding[] => {
    if (status === undefined)
      return [unchecked('ddns.records', `dynamic DNS of workspace ${id}`, { detail: 'only the running panel knows how the last update ended', fix: `${invocation()} up`, workspace: id })]
    return status.records.filter(record => record.state === 'error').map(record => problem('ddns.records', `dynamic DNS cannot update ${record.host} (${record.type})`, {
      ...(record.message === null ? {} : { detail: safeText(record.message) }),
      fix: `check the "${record.account}" account's credentials in Workspace settings → Dynamic DNS`,
      workspace: id,
    }))
  })
  return findings.length > 0 || workspaces.length === 0 ? findings : [passed('ddns.records', 'no dynamic DNS record is failing')]
}
