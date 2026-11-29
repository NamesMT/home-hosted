import process from 'node:process'

/**
 * A value quoted for the shell a person will paste it into. POSIX gets single quotes (`'\''` for an
 * embedded one); `cmd.exe` has no single-quote quoting, so Windows gets double quotes.
 */
export function shellQuote(value: string): string {
  return process.platform === 'win32'
    ? `"${value}"`
    : `'${value.replace(/'/g, `'\\''`)}'`
}
