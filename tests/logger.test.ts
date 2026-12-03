import { rolldown, type RollupLog } from 'rolldown'
import { expect, test, vi } from 'vitest'
import { dts, type Options } from '../src/index.ts'
import { fixture } from './utils.ts'

// Both kinds of warnings: one of resolving options, one of a plugin hook.
const OPTION_WARNING = 'The `tsrs` options are ignored'
const HOOK_WARNING = 'cjs-syntax.d.ts uses CommonJS dts syntax'

/**
 * Builds with Rolldown directly, to see which channel each warning takes.
 */
async function build(options: Options) {
  const warnings: string[] = []
  const bundle = await rolldown({
    input: fixture('logger/cjs-syntax.d.ts'),
    plugins: dts({ dtsOnly: true, tsrs: { vfs: true }, ...options }),
    onLog(level, log: RollupLog) {
      if (level === 'warn') warnings.push(log.message)
    },
  })
  await bundle.generate({ format: 'es' })
  await bundle.close()
  return warnings
}

const containing = (message: string) => expect.stringContaining(message)

test('warns through the `logger` option if provided', async () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  expect(await build({ logger })).toEqual([])
  expect(logger.warn.mock.calls).toEqual([
    [containing(OPTION_WARNING)],
    [containing(HOOK_WARNING)],
  ])
})

// No plugin context exists while resolving the options.
test('warns through the console and Rolldown without a logger', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await build({})).toEqual([containing(HOOK_WARNING)])
  expect(warn.mock.calls).toEqual([[containing(OPTION_WARNING)]])
})
