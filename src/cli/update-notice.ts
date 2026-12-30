import type { UpdateView } from '#src/shared/contracts'
import { dim, invocation, paint } from '#src/cli/io'

/** `status` rows for a newer release, from the cached answer; none while there is nothing to say. */
export function updateRows(update: UpdateView | null): Array<[string, string]> {
  if (update === null || !update.available)
    return []
  return [
    ['update', `${paint('33', `home-hosted ${update.latest} is out`)} — update through the original installer (global npm only: \`npm install -g home-hosted@latest\`), check which servers stop, then run \`${invocation()} restart\``],
    ['', dim(`release notes: ${update.releaseUrl}`)],
    ...update.notes.map((note): [string, string] => ['', `${paint('33', 'you must act')} ${dim(`(${note.version})`)} ${note.text}`]),
    ...(update.notesOmitted > 0 ? [['', `and ${update.notesOmitted} more in the release notes`] as [string, string]] : []),
  ]
}
