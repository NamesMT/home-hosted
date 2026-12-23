import path from 'node:path'

/** True when `child` is `parent` itself or lives underneath it. Lexical: links are not resolved. */
export function isInside(parent: string, child: string): boolean {
  // `path.relative` is case-insensitive on Windows, and absolute there across drives.
  const relative = path.relative(parent, child)
  // Only a whole `..` segment leaves the parent: `..data` is an ordinary name.
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
