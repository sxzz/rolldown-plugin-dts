import fs from 'node:fs'
import module, { createRequire } from 'node:module'
import path from 'node:path'
import url, { fileURLToPath } from 'node:url'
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

/**
 * Resolve a path inside `tests/fixtures`
 */
export function fixture(...paths: string[]): string {
  return path.resolve(import.meta.dirname, 'fixtures', ...paths)
}

//#region logs

export type RecordedLogLevel = 'warn' | 'error'

export interface RecordedLog {
  level: RecordedLogLevel
  /** `rolldown` for logs passed to `onLog`, `console` for direct calls. */
  source: 'rolldown' | 'console'
  message: string
  code?: string
  asserted: boolean
}

/**
 * Warnings and errors of the current test. `tests/setup.ts` fails the test if
 * any of them is not asserted.
 */
export const recordedLogs: RecordedLog[] = []

export function recordLog(
  level: RecordedLogLevel,
  source: RecordedLog['source'],
  message: string,
  code?: string,
): void {
  recordedLogs.push({ level, source, message, code, asserted: false })
}

export function formatLog(log: RecordedLog): string {
  return `[${log.source} ${log.level}${log.code ? ` ${log.code}` : ''}] ${log.message}`
}

/**
 * Returns the messages of the warnings that have not been asserted yet, and
 * marks them as asserted. Use it to assert the exact list of warnings, e.g.
 * `expect(takeWarnings()).toEqual([])` right after a build.
 */
export function takeWarnings(): string[] {
  return recordedLogs
    .filter((log) => log.level === 'warn' && !log.asserted)
    .map((log) => {
      log.asserted = true
      return normalizePath(log.message)
    })
}

/**
 * Collects the warnings of Rolldown, ignoring `info` and `debug` logs.
 */
function onLog(level: string, log: RollupLog): void {
  if (level === 'warn') {
    recordLog('warn', 'rolldown', log.message, log.code)
  }
}

//#endregion

type TestInputOptions = Omit<InputOptions, 'onLog' | 'onwarn' | 'logLevel'>

/**
 * Builds with Rolldown and returns the output chunks and their snapshot.
 *
 * Unlike `rolldownBuild` of `@sxzz/test-utils`, every warning is collected,
 * and must be asserted with `toHaveBeenWarned` or `takeWarnings`.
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
