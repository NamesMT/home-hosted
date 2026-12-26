import { describe, expect, it } from 'vitest'
import { diskFindings } from '#src/cli/doctor/disk'

const disk = (usedPercent: number) => ({ path: '/data', totalBytes: 100, freeBytes: 100 - usedPercent, usedPercent })

describe('the disk check', () => {
  it('judges by the configured threshold alone', () => {
    expect(diskFindings({ diskPaths: ['.'], diskUsedPercent: 50 }, [disk(50)])).toMatchObject([{ status: 'problem' }])
    expect(diskFindings({ diskPaths: ['.'], diskUsedPercent: 99 }, [disk(98)])).toMatchObject([{ status: 'ok' }])
    expect(diskFindings({ diskPaths: ['.'], diskUsedPercent: 0 }, [disk(100)])).toMatchObject([{ status: 'ok', title: expect.stringContaining('switched off') }])
  })

  it('says which path it could not read', () => {
    expect(diskFindings({ diskPaths: ['/gone', '.'], diskUsedPercent: 90 }, [null, disk(10)])).toMatchObject([{ status: 'unchecked', title: 'the disk of "/gone"' }])
  })
})
