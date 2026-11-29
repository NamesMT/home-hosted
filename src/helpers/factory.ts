import { createFactory } from 'hono/factory'

/**
 * Every route is built from this factory and chained so Hono keeps the full route map in its type,
 * which `AppType` exports for `hc<AppType>` clients and the OpenAPI document.
 */
export const appFactory = createFactory()
