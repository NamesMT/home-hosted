/** Which log file a download link may point at: only one in the panel's file list, which is built from disk. */
export interface LogFileEntry {
  name: string
}

/** The file named `preferred` when it is on disk, else `null` — so a caller can hide the control. */
export function existingLogFile(files: readonly LogFileEntry[], preferred: string): string | null {
  return files.some(file => file.name === preferred) ? preferred : null
}
