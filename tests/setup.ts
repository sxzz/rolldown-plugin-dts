import { rm } from 'node:fs/promises'
import { format } from 'node:util'
import { afterEach, beforeEach, vi } from 'vitest'
import { getTestDir, recordedLogs, recordLog } from './utils.ts'

// The directory of `getTestDir` starts empty.
// `info` and `debug` logs are ignored, while every warning and error has to be
// asserted, see `recordLog`.
beforeEach(async () => {
  await rm(getTestDir(), { recursive: true, force: true })

  recordedLogs.warnings.length = recordedLogs.errors.length = 0
  for (const level of ['info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {})
  }
  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) =>
      recordLog(level, format(...args)),
    )
  }
})

afterEach(() => {
  // A test may restore all mocks itself, so the logs are not read from spies.
  for (const level of ['info', 'debug', 'warn', 'error'] as const) {
    // eslint-disable-next-line no-console
    vi.mocked(console[level]).mockRestore?.()
  }

  const unasserted = [
    ...recordedLogs.warnings.map((message) => `[warn] ${message}`),
    ...recordedLogs.errors.map((message) => `[error] ${message}`),
  ]
  recordedLogs.warnings.length = recordedLogs.errors.length = 0
  if (unasserted.length) {
    throw new Error(
      `Unexpected warnings or errors, assert warnings with \`takeWarnings\`:\n - ${unasserted.join('\n - ')}`,
    )
  }
})
