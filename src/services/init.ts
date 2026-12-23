import type { Stats } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import { shellQuote } from '#src/helpers/shell'
import { appVersion } from '#src/helpers/version'

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

export interface InitOptions {
  dir: string
  name: string
  pm: PackageManager
  install: boolean
  git: boolean
}

export interface InitResult {
  dir: string
  created: boolean
  files: string[]
  installed: boolean
  git: boolean
}

/** The scripts every scaffolded project gets; all of them keep state inside the project. */
export function projectScripts(): Record<string, string> {
  const withState = (args: string): string => `home-hosted ${args} --home ./state`
  return {
    up: withState('up'),
    down: withState('down'),
    restart: withState('restart'),
    status: withState('status'),
    migrate: withState('migrate'),
  }
}

/** `home-hosted` is pinned to the version that wrote the project, and open to newer ones. */
export function projectManifest(name: string): string {
  return `${JSON.stringify({
    name,
    version: '0.1.0',
    private: true,
    description: 'Servers supervised by home-hosted.',
    type: 'module',
    engines: { node: '>=24.0.0' },
    scripts: projectScripts(),
    dependencies: { 'home-hosted': `^${appVersion()}` },
  }, null, 2)}\n`
}

/** State stays out; the workspace definitions worth committing are un-ignored explicitly. */
export function projectGitignore(): string {
  // Git will not descend into an excluded directory, so `!state/.hh/*/` must come before the file negations.
  return `node_modules/

# home-hosted: state is local, the workspace definitions are tracked
state/.hh/*
!state/.hh/settings.json
!state/.hh/workspaces.json
state/.hh/*/*
!state/.hh/*/
!state/.hh/*/settings.json
!state/.hh/*/servers.config.json
data/
`
}

export function isEmptyDir(dir: string): boolean {
  try {
    return fs.readdirSync(dir).every(entry => entry === '.git')
  }
  catch {
    return true
  }
}

function assertUsableDir(dir: string): void {
  let stats: Stats | null = null
  try {
    stats = fs.statSync(dir)
  }
  catch {
    return
  }
  if (!stats.isDirectory())
    throw new Error(`${dir} exists and is not a directory`)
  if (!isEmptyDir(dir))
    throw new Error(`${dir} is not empty — pick another directory, or empty it first`)
}

/** Writes the project skeleton. Nothing is installed or initialized here. */
export function scaffold(options: InitOptions): InitResult {
  const dir = path.resolve(options.dir)
  assertUsableDir(dir)

  const existed = fs.existsSync(dir)
  fs.mkdirSync(dir, { recursive: true })

  const files: Array<[string, string]> = [
    ['package.json', projectManifest(options.name)],
    ['.gitignore', projectGitignore()],
  ]
  for (const [name, contents] of files)
    fs.writeFileSync(path.join(dir, name), contents)

  return {
    dir,
    created: !existed,
    files: files.map(([name]) => name),
    installed: false,
    git: false,
  }
}

export const PACKAGE_MANAGERS: PackageManager[] = ['pnpm', 'npm', 'yarn', 'bun']

/** The package manager this machine actually has, preferring pnpm. */
export function detectPackageManager(exists: (command: string) => boolean): PackageManager {
  const found = PACKAGE_MANAGERS.find(pm => exists(pm))
  return found ?? 'npm'
}

export function runCommand(pm: PackageManager, script: string): string {
  return pm === 'npm' ? `npm run ${script}` : `${pm} run ${script}`
}

/** Runs the project's own `home-hosted`, for a command that has no script. */
function panelCommand(pm: PackageManager, args: string): string {
  const exec = { pnpm: 'pnpm exec', npm: 'npx', yarn: 'yarn', bun: 'bunx' }[pm]
  return `${exec} home-hosted ${args} --home ./state`
}

/** One line of `init`'s "Next:" block: a command to type, or prose about the step above. */
export interface NextStep {
  /** Already `cd`-prefixed; `null` when the line is prose about the step above. */
  command: string | null
  text: string
}

export function nextSteps(pm: PackageManager, install: boolean, cd: string): NextStep[] {
  // `cd` belongs on the first command only: every later line runs from the project.
  const steps: NextStep[] = []
  const lead = (command: string): string => (steps.length === 0 ? `${cd}${command}` : command)

  // The scripts shell out to `node_modules/.bin/home-hosted`, which `--no-install` leaves absent.
  if (!install)
    steps.push({ command: lead(installCommand(pm)), text: 'install the dependency' })
  // No password may be named here: the first-run secret is random and `up` prints it once.
  steps.push({ command: lead(runCommand(pm, 'up')), text: 'start the panel — it prints the first-run secret once, on this line' })
  steps.push({ command: null, text: 'then change that secret under Global settings → Accounts, and add your servers' })
  steps.push({ command: panelCommand(pm, 'account create agent --scope read'), text: 'an account for scripts and agents, with the least it needs' })
  return steps
}

/** The `cd` that reaches a scaffolded project, quoted for the shell it will be pasted into. */
export function cdCommand(where: string): string {
  return `cd ${shellQuote(where)} && `
}

/** Install arguments for a scaffolded project (the manifest already lists the dependency). */
export function installArgs(pm: PackageManager): string[] {
  return pm === 'yarn' ? [] : ['install']
}

/** The install command as typed (`yarn` takes no argument); not `runCommand`, which runs a script. */
export function installCommand(pm: PackageManager): string {
  return [pm, ...installArgs(pm)].join(' ')
}
