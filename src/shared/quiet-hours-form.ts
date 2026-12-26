import type { QuietHours } from './contracts'

/** Quiet hours as both UIs edit them: the times stay in the boxes while the switch is off. */
export interface QuietHoursForm {
  enabled: boolean
  from: string
  to: string
}

export function quietHoursForm(hours?: QuietHours): QuietHoursForm {
  return { enabled: hours !== undefined, from: hours?.from ?? '22:00', to: hours?.to ?? '07:00' }
}

/** What a save sends: the hours, `null` for off, or nothing when they are as they were. */
export function quietHoursPatch(live: QuietHours | undefined, { enabled, from, to }: QuietHoursForm): { quietHours?: QuietHours | null } {
  if (!enabled)
    return live === undefined ? {} : { quietHours: null }
  return live?.from === from && live.to === to ? {} : { quietHours: { from, to } }
}
