/** Written when `$HHOSTED_HOME` has no state yet. Seeds never declare servers: home-hosted ships none. */

/** `$HHOSTED_HOME/.hh/settings.json`. */
export const SEED_GLOBAL_SETTINGS = {
  $schema: './settings.schema.json',
  control: {
    port: 3999,
    host: 'local',
    openBrowser: false,
  },
} as const

/** `$HHOSTED_HOME/.hh/<id>/settings.json`. */
export const SEED_WORKSPACE_SETTINGS = {
  $schema: './settings.schema.json',
  defaults: {
    enabled: true,
    autostart: false,
    bind: 'local',
    onPortConflict: 'block',
  },
} as const

/** `$HHOSTED_HOME/.hh/<id>/servers.config.json`. */
export const SEED_SERVERS_FILE = {
  $schema: './servers.config.schema.json',
  servers: [],
} as const
