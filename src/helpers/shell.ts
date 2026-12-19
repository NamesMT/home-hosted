import process from 'node:process'

/**
 * A value quoted for the shell a person will paste it into. POSIX gets single quotes (`'\''` for an
 * embedded one). `cmd.exe` has no single-quote quoting, so Windows gets double quotes — where a
 * backslash run before a quote is an escape and `%` expands a variable, so both are doubled.
 */
export function shellQuote(value: string): string {
  return process.platform === 'win32' ? quoteForCmd(value) : `'${value.replace(/'/g, `'\\''`)}'`
}

/** Exported so the `cmd.exe` rule can be tested on any platform; `process.platform` cannot be faked. */
export function quoteForCmd(value: string): string {
  // Only a run of backslashes followed by a quote (or the end of the value) is special to cmd.
  let out = ''
  for (let index = 0; index < value.length;) {
    if (value[index] !== '\\') {
      out += value[index++]
      continue
    }
    let run = 0
    while (value[index] === '\\') {
      run += 1
      index += 1
    }
    out += '\\'.repeat(value[index] === undefined || value[index] === '"' ? run * 2 : run)
    if (value[index] === '"') {
      out += '""'
      index += 1
    }
  }
  return `"${out.replaceAll('%', '%%')}"`
}
