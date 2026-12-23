// A stand-in for rclone/scp: `copy <archive> <dir>`, plus the ways a real one goes wrong.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const [mode, archive, target, extra] = process.argv.slice(2)
const file = path.join(target, path.basename(archive))
const log = line => fs.appendFileSync(path.join(target, 'log.txt'), `${line}\n`)

switch (mode) {
  case 'copy':
    log(`start ${path.basename(archive)}`)
    fs.copyFileSync(archive, file)
    setTimeout(() => log(`end ${path.basename(archive)}`), Number(extra ?? 0))
    break
  case 'damage':
    fs.writeFileSync(file, fs.readFileSync(archive).subarray(0, -1))
    break
  case 'fail':
    for (let i = 0; i < 5000; i++)
      process.stdout.write(`noise ${i}\n`)
    process.stderr.write('\u001B[31mremote said no\u001B[0m\n')
    process.exitCode = 7
    break
  case 'hang': {
    // A child of its own, as scp starts ssh: both have to go.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
    log(`pids ${process.pid} ${child.pid}`)
    setInterval(() => {}, 1000)
    break
  }
  case 'dump':
    // As `restic dump` does: the archive itself on stdout, then trouble.
    process.stdout.write(fs.readFileSync(archive))
    process.exitCode = 3
    break
  case 'env':
    log(JSON.stringify({ env: process.env, argv: process.argv.slice(2) }))
    break
  case 'sha':
    // Far more than the runner keeps, so only a search of the whole output finds the hash.
    process.stdout.write(`${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()}  ${file}\n`)
    process.stdout.write('padding\n'.repeat(5000))
    break
}
