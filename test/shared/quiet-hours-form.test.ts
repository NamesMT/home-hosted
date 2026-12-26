import { expect, it } from 'vitest'
import { quietHoursForm, quietHoursPatch } from '#src/shared/quiet-hours-form'

it('sends quiet hours only when they changed, and null to switch them off', () => {
  const night = { from: '22:00', to: '07:00' }
  expect(quietHoursPatch(undefined, quietHoursForm())).toEqual({})
  expect(quietHoursPatch(night, quietHoursForm(night))).toEqual({})
  expect(quietHoursPatch(undefined, { ...quietHoursForm(), enabled: true })).toEqual({ quietHours: night })
  expect(quietHoursPatch(night, { ...quietHoursForm(night), to: '08:00' })).toEqual({ quietHours: { from: '22:00', to: '08:00' } })
  expect(quietHoursPatch(night, { ...quietHoursForm(night), enabled: false })).toEqual({ quietHours: null })
  expect(quietHoursPatch(night, quietHoursForm(), quietHoursForm()), 'switched on elsewhere since').toEqual({})
})
