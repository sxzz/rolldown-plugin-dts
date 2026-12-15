import fs from 'node:fs'
import module, { createRequire } from 'node:module'
import path from 'node:path'
import url, { fileURLToPath } from 'node:url'
import { format } from 'node:util'
import {
  rolldownBuild as _rolldownBuild,
  normalizePath,
} from '@sxzz/test-utils'
import {
  build as _build,
  type BuildOptions,
  type ExistingRawSourceMap,
  type InputOption,
  type InputOptions,
  type OutputOptions,
  type RolldownOutput,
  type RollupLog,
} from 'rolldown'
import { vi, type Mock } from 'vitest'
import { dts, type Logger, type Options } from '../src/index.ts'

/**
 * Resolve a path inside `tests/fixtures`
 */
export function fixture(...paths: string[]): string {
  return path.resolve(import.meta.dirname, 'fixtures', ...paths)
}

//#region logs
// Every warning and error of a test has to be asserted, whichever channel
// emits it: Rolldown logs of `rolldownBuild` and `build`, `console` (spied in
// `tests/setup.ts`), or the logger of `createLogger`.

export const recordedLogs: { warnings: string[]; errors: string[] } = {
  warnings: [],
  errors: [],
}

/**
 * Warnings that `resolveOptions` emits only once per module instance, i.e. once
 * per test file. They depend on the order of tests rather than on a single
 * test, so they are not recorded.
 */
const ONCE_PER_FILE_WARNINGS = [
  'TypeScript Go is experimental.',
  'tsrs support is highly experimental',
]

export function recordLog(level: 'warn' | 'error', message: string): void {
  if (level === 'error') {
    recordedLogs.errors.push(message)
  } else if (ONCE_PER_FILE_WARNINGS.every((w) => !message.includes(w))) {
    recordedLogs.warnings.push(message)
  }
}

/**
 * Returns the warnings recorded since the last call, with normalized paths.
 * `tests/setup.ts` fails the test if any warning is left untaken, so assert
 * the exact list, e.g. `expect(takeWarnings()).toEqual([...])`.
 */
export function takeWarnings(): string[] {
  return recordedLogs.warnings
    .splice(0)
    .map((message) => normalizePath(message))
}

/**
 * A `logger` option for unit tests of `resolveOptions`, which records warnings
 * and errors. `info` is a mock, which tests may inspect but never have to.
 */
export function createLogger(): Logger & { info: Mock<Logger['info']> } {
  return {
    info: vi.fn(),
    warn: (...args) => recordLog('warn', format(...args)),
    error: (...args) => recordLog('error', format(...args)),
  }
}

/** Records the warnings of Rolldown, ignoring `info` and `debug` logs. */
function onLog(level: string, log: RollupLog): void {
  if (level === 'warn') recordLog('warn', log.message)
}

//#endregion

type TestInputOptions = Omit<InputOptions, 'onLog' | 'onwarn' | 'logLevel'>

/**
 * Builds with Rolldown and returns the output chunks and their snapshot.
 *
 * Unlike `rolldownBuild` of `@sxzz/test-utils`, every warning is collected,
 * and must be asserted with `takeWarnings`.
 */
export function rolldownBuild(
  input: InputOption,
  plugins: InputOptions['plugins'] = [],
  inputOptions: TestInputOptions = {},
  outputOptions: OutputOptions = {},
): Promise<{ chunks: RolldownOutput['output']; snapshot: string }> {
  return _rolldownBuild(
    input,
    plugins,
    { ...inputOptions, onLog },
    outputOptions,
  )
}

/**
 * `rolldownBuild` with only the dts plugin.
 */
export function buildDts(
  input: InputOption,
  dtsOptions?: Options,
  inputOptions?: TestInputOptions,
  outputOptions?: OutputOptions,
): ReturnType<typeof rolldownBuild> {
  return rolldownBuild(input, [dts(dtsOptions)], inputOptions, outputOptions)
}

/**
 * `build` of Rolldown, with the logs collected like `rolldownBuild`.
 */
export function build(
  options: Omit<BuildOptions, 'onLog' | 'onwarn' | 'logLevel'>,
): Promise<RolldownOutput> {
  return _build({ ...options, onLog })
}

const require = createRequire(import.meta.url)

/**
 * Resolve the tsgo executable of `typescript-next`.
 */
export function getTsgoPath(): string {
  const moduleUrl = import.meta.resolve('typescript-next')
  // typescript-next's getExePath takes the Node modules as an argument
  const getExePath: any = require(
    path.join(path.dirname(fileURLToPath(moduleUrl)), 'getExePath.js'),
  )
  return (typeof getExePath === 'function' ? getExePath : getExePath.default)({
    fs,
    module,
    path,
    url,
  })
}

/**
 * Find and parse a source map from the output chunks
 */
export function findSourceMapChunk(
  chunks: RolldownOutput['output'],
  fileName: string,
): ExistingRawSourceMap {
  const chunk = chunks.find((chunk) => chunk.fileName === fileName)

  if (!chunk) {
    throw new Error(
      `Unable to find file ${fileName} from the following chunks: ${chunks.map((chunk) => chunk.fileName).join(', ')}`,
    )
  }

  if (chunk.type !== 'asset') {
    throw new Error('Sourcemap chunk is not an asset')
  }

  if (typeof chunk.source !== 'string') {
    throw new TypeError('Sourcemap chunk source is not a string')
  }

  const map = JSON.parse(chunk.source) as ExistingRawSourceMap
  return map
}
