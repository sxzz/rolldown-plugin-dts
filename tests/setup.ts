import { format } from 'node:util'
import { normalizePath } from '@sxzz/test-utils'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import {
  formatLog,
  recordedLogs,
  recordLog,
  type RecordedLogLevel,
} from './utils.ts'

// `info` and `debug` logs are ignored, while every warning and error has to be
// asserted. Rolldown logs and the `logger` option are recorded by helpers in
// `./utils.ts`, see `recordLog`.
beforeEach(() => {
  recordedLogs.length = 0
  for (const level of ['info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {})
  }
  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) =>
      recordLog(level, 'console', format(...args)),
    )
  }
})

afterEach(() => {
  // A test may restore all mocks itself, so the logs are not read from spies.
  for (const level of ['info', 'debug', 'warn', 'error'] as const) {
    // eslint-disable-next-line no-console
    vi.mocked(console[level]).mockRestore?.()
  }

  const unasserted = recordedLogs.filter((log) => !log.asserted)
  recordedLogs.length = 0
  if (unasserted.length) {
    throw new Error(
      `Unexpected warnings or errors, assert them with \`toHaveBeenWarned\`, \`toHaveBeenErrored\` or \`takeWarnings\`:\n - ${unasserted
        .map(formatLog)
        .join('\n - ')}`,
    )
  }
})

declare module 'vitest' {
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    // eslint-disable-next-line unused-imports/no-unused-vars -- must match the declaration of Vitest
    T = unknown,
  > {
    /**
     * Asserts that a warning containing (or matching) the message was emitted
     * through any channel (Rolldown log, `logger` option or `console.warn`),
     * and marks every such warning as asserted.
     */
    toHaveBeenWarned: () => R
    /** Like `toHaveBeenWarned`, for `console.error`. */
    toHaveBeenErrored: () => R
  }
}

function matchLogs(level: RecordedLogLevel, expected: unknown) {
  if (typeof expected !== 'string' && !(expected instanceof RegExp)) {
    throw new TypeError('The expected message must be a string or a RegExp')
  }
  const logs = recordedLogs.filter((log) => log.level === level)
  const matched = logs.filter((log) =>
    [log.message, normalizePath(log.message)].some((message) =>
      typeof expected === 'string'
        ? message.includes(expected)
        : expected.test(message),
    ),
  )
  for (const log of matched) log.asserted = true

  const name = level === 'warn' ? 'warned' : 'errored'
  return {
    pass: matched.length > 0,
    message: () =>
      matched.length
        ? `expected ${String(expected)} not to have been ${name}`
        : `expected ${String(expected)} to have been ${name}${
            logs.length
              ? `.\n\nActual messages:\n\n - ${logs.map(formatLog).join('\n - ')}`
              : ', but nothing was logged.'
          }`,
  }
}

expect.extend({
  toHaveBeenWarned(received: unknown) {
    return matchLogs('warn', received)
  },
  toHaveBeenErrored(received: unknown) {
    return matchLogs('error', received)
  },
})
