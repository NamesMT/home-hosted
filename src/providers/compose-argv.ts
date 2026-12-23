import path from 'node:path'

/** Reading a compose command line, apart from `docker.ts` so `down` and `restart` load no schema for it. */

/** `docker`'s own options before `compose`, whose value is the next word. */
const DOCKER_VALUE_FLAGS = new Set(['-c', '--context', '-H', '--host', '-l', '--log-level', '--config'])

export function composeArgv(command: string, args: string[]): string[] | null {
  const name = path.basename(command).toLowerCase().replace(/\.exe$/, '')
  if (name === 'docker-compose')
    return args
  if (name !== 'docker')
    return null

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === 'compose')
      return args.slice(index + 1)
    if (arg.startsWith('-')) {
      // `docker --context box compose up`: the flag's value is not the subcommand.
      if (DOCKER_VALUE_FLAGS.has(arg) && !arg.includes('='))
        index += 1
      continue
    }
    return null
  }
  return null
}

/** Whether this argv runs a compose stack, without resolving anything. */
export function isComposeCommand(command: string, args: string[]): boolean {
  return composeArgv(command, args) !== null
}
