#!/usr/bin/env node
/**
 * The published entry point. It prefers the built CLI and falls back to the
 * TypeScript sources, so a linked checkout works before its first build.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Refuse clearly on an old Node, before anything imports the sources: npm only warns about
 * `package.json#engines`, and an old Node cannot parse `src/` to run a check there. A literal, held to
 * `engines` by `test/scripts/node-floor.test.ts`.
 */
const REQUIRED_MAJOR = 24
const isBun = Boolean(process.versions.bun)
const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10)
if (!isBun && !(major >= REQUIRED_MAJOR)) {
  process.stderr.write(
    `home-hosted needs Node ${REQUIRED_MAJOR} or newer — this is ${process.versions.node}.\n`
    + `Install a newer Node (https://nodejs.org) or run it with \`npx node@${REQUIRED_MAJOR} bin/home-hosted.mjs\`.\n`,
  )
  process.exit(1)
}

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const built = path.join(root, 'dist', 'cli.js')
// Preserve the entry path used by detached panels and nannies. The installed CLI can
// receive signals directly and needs no second runtime waiting for it to exit.
process.env.HHOSTED_PROJECT ??= process.cwd()
const hasBuild = fs.existsSync(built)
// Keep caller-only flags (e.g. a relative --require) out of daemon, nanny and service launches.
if (hasBuild && process.execArgv.length === 0) {
  process.argv[1] = built
  void import(pathToFileURL(built).href).catch(startFailed)
}
else {
  // A checkout needs its own working directory to resolve the tsx loader.
  const commandArgs = hasBuild
    ? [built, ...process.argv.slice(2)]
    : [...(isBun ? [] : ['--import', 'tsx']), path.join(root, 'src', 'cli.ts'), ...process.argv.slice(2)]
  const child = spawn(process.execPath, commandArgs, { cwd: hasBuild ? process.cwd() : root, stdio: 'inherit' })

  // A supervisor may signal only the launcher, leaving the child behind.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill(signal)
    })
  }

  child.once('error', startFailed)
  child.once('exit', (code, signal) => {
    process.exit(code ?? (signal === null ? 0 : 1))
  })
}

function startFailed(error) {
  process.stderr.write(`home-hosted could not start: ${error.message}\n`)
  process.exit(1)
}
