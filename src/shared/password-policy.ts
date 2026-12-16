/** Advisory only. Short secrets never block a bind or a password change. */
export const WEAK_PASSWORD_LENGTH = 8

/** Characters, not UTF-16 units: an emoji is one character to the person typing it. */
export function passwordLength(password: string): number {
  return [...password].length
}
