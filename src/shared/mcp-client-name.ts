const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo'

/** What the client calls itself: `_meta` (modern) or `initialize` (legacy). Other legacy requests do not say. */
export function clientName(raw: unknown): string | undefined {
  const params = (raw as { params?: Record<string, unknown> } | null)?.params
  const meta = params?._meta as Record<string, unknown> | null | undefined
  const info = (meta?.[META_CLIENT_INFO] ?? params?.clientInfo) as { name?: unknown } | null | undefined
  return typeof info?.name === 'string' ? info.name : undefined
}
