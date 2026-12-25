import type { AppState, JobEntryView, ServerPatch, SettingsPatch, SettingsView, SseMessage, WorkspaceSettingsView } from '#src/shared/contracts'
import { describe, expect, it } from 'vitest'

/** `true` for `any`, and for the `{ [x: string]: any }` an inferred schema collapses to. */
type Collapsed<T> = 0 extends 1 & T ? true : string extends keyof T ? true : false

type Server = AppState['workspaces'][number]['servers'][number]

/** Checked by the type checker: a collapsed type compiles everywhere else, and hides every mistake. */
const collapsed: {
  state: Collapsed<AppState>
  server: Collapsed<Server>
  health: Collapsed<Server['config']['health']['http']>
  deploy: Collapsed<NonNullable<Server['config']['deploy']>['steps'][number]>
  serverPatch: Collapsed<NonNullable<ServerPatch['deploy']>>
  job: Collapsed<JobEntryView>
  settings: Collapsed<SettingsView['host']>
  settingsPatch: Collapsed<NonNullable<NonNullable<SettingsPatch['control']>['auth']>>
  workspaceSettings: Collapsed<WorkspaceSettingsView>
  frame: Collapsed<SseMessage>
} = { state: false, server: false, health: false, deploy: false, serverPatch: false, job: false, settings: false, settingsPatch: false, workspaceSettings: false, frame: false }

describe('the inferred contract types', () => {
  it('are none of them any', () => {
    expect(Object.values(collapsed)).not.toContain(true)
  })
})
