import process from 'node:process'

/**
 * How to run this CLI again in the same runtime (under tsx, with the resolved loader). Reads no
 * state directory, so the CLI can import it before `--home`/`--project` are applied.
 */
export function runtimeArgs(): string[] {
  let resolved: string | null = null
  const resolveTsx = (): string => resolved ??= import.meta.resolve('tsx')

  return process.execArgv.map((arg) => {
    if (arg === 'tsx')
      return resolveTsx()
    if (arg.startsWith('--import=') && arg.slice('--import='.length) === 'tsx')
      return `--import=${resolveTsx()}`
    return arg
  })
}

/** The hidden command a persistent entry runs under; one definition, because `providers/identity.ts` reads the argv back. */
export const NANNY_COMMAND = '__nanny'

export function nannyArgv(entry: string, id: string, specPath: string, statePath: string): string[] {
  return [...runtimeArgs(), entry, NANNY_COMMAND, '--id', id, '--spec', specPath, '--state', statePath]
}
