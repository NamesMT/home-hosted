/** The SSE bucket key, shared by the dispatcher and both UIs: a server id is only unique within its workspace. */
export function serverKey(workspaceId: string, serverId: string): string {
  return `${workspaceId}/${serverId}`
}
