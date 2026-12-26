import type { ActionOrigin } from '#src/shared/contracts'

const CHANNEL: Record<string, string> = { ui: 'UI', api: 'API', cli: 'CLI', mcp: 'MCP', open: 'API, no sign-in', file: 'edited file', hook: 'push webhook' }

/**
 * Who asked, in one line: `agents · “dsh” · API`. The quotes mark the part a caller says of itself,
 * so a claimed name never reads like the account that was proven. Empty for the panel's own doing.
 */
export function originLabel(origin: Partial<ActionOrigin>): string {
  return [
    origin.account,
    origin.client === undefined ? undefined : `“${origin.client}”`,
    origin.via === undefined ? undefined : CHANNEL[origin.via] ?? origin.via,
  ].filter(part => part !== undefined).join(' · ')
}
