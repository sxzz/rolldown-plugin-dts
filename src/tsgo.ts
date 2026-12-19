import { fileURLToPath, pathToFileURL } from 'node:url'
import { styleText } from 'node:util'
import {
  getPackageInfo,
  require,
  tryRequire,
  tryResolve,
  tryResolveFrom,
} from './utils/require.ts'
import type { Logger } from './options.ts'
import type * as TsgoApiModule from 'typescript-next/async'
import type * as TsgoFsModule from 'typescript-next/fs'

/** Compilers exposing the TypeScript 7 Node API. */
export type NativeCompiler = 'tsgo' | 'tsrs'

const PACKAGE_NAMES: Record<NativeCompiler, string> = {
  tsgo: 'typescript',
  tsrs: 'tsrs',
}

function resolveSubpath(
  compiler: NativeCompiler,
  modulePath: string,
  subpath: string,
): string | undefined {
  const packageName = PACKAGE_NAMES[compiler]
  return tryResolveFrom(`${packageName}/${subpath}`, modulePath)
}

export function getDefaultTsgoModuleUrl(
  compiler: NativeCompiler = 'tsgo',
): string | undefined {
  const packageName = PACKAGE_NAMES[compiler]
  try {
    // Tests replace the CommonJS resolver to exercise different installations.
    if (import.meta.TEST) {
      const modulePath = tryResolve(packageName)
      return modulePath && pathToFileURL(modulePath).href
    }
    return import.meta.resolve(packageName)
  } catch {}
}

export function tryLoadTsgoApi(
  moduleUrl: string | undefined,
  compiler: NativeCompiler = 'tsgo',
): typeof TsgoApiModule | undefined {
  if (moduleUrl == null) return

  const modulePath = getTsgoModulePath(moduleUrl, compiler)
  const apiPath = resolveSubpath(compiler, modulePath, 'async')
  const api = apiPath ? tryRequire<typeof TsgoApiModule>(apiPath) : undefined
  return api?.Program?.prototype.getDeclarationEmit ? api : undefined
}

/**
 * Whether `moduleUrl` is the installed TypeScript 7.0, which only ships the
 * `tsgo` CLI without the declaration emit API.
 *
 * @deprecated Remove together with the CLI backend in the next minor.
 */
export function isLegacyTsgo(moduleUrl: string | undefined): boolean {
  return (
    moduleUrl != null &&
    moduleUrl === getDefaultTsgoModuleUrl() &&
    !!getPackageInfo('typescript')?.version.startsWith('7.0.') &&
    !tryLoadTsgoApi(moduleUrl)
  )
}

export function loadTsgoApi(
  moduleUrl: string | undefined,
  logger?: Logger,
  compiler: NativeCompiler = 'tsgo',
): typeof TsgoApiModule {
  moduleUrl ??= getDefaultTsgoModuleUrl(compiler)
  const api = tryLoadTsgoApi(moduleUrl, compiler)
  if (!api) {
    throw new Error(
      compiler === 'tsrs'
        ? 'tsrs is not installed or does not support declaration emit. Install `tsrs` or set `tsrs.moduleUrl` to a compatible version.'
        : 'The selected TypeScript version does not support tsgo. Install TypeScript 7.1, or set `tsgo.moduleUrl` to a compatible version.',
    )
  }

  if (logger) {
    const label = getTsgoPackageLabel(moduleUrl!, compiler)
    logger.info(`Emit types with ${styleText('underline', label)}`)
  }
  return api
}

// Read the version next to `moduleUrl` so aliased packages (`typescript-next`)
// and custom URLs report what is actually loaded.
function getTsgoPackageLabel(
  moduleUrl: string,
  compiler: NativeCompiler,
): string {
  const modulePath = getTsgoModulePath(moduleUrl, compiler)
  const pkgJsonPath = resolveSubpath(compiler, modulePath, 'package.json')
  const pkg = pkgJsonPath
    ? tryRequire<{ name?: string; version?: string }>(pkgJsonPath)
    : undefined
  const name = pkg?.name || PACKAGE_NAMES[compiler]
  return pkg?.version ? `${name}@${pkg.version}` : name
}

export function loadTsgoFileSystem(
  moduleUrl: string | undefined,
  compiler: NativeCompiler = 'tsgo',
): typeof TsgoFsModule {
  moduleUrl ??= getDefaultTsgoModuleUrl(compiler)
  if (moduleUrl == null) {
    throw new Error(
      compiler === 'tsrs'
        ? 'No tsrs module found.'
        : 'No TypeScript module found.',
    )
  }
  const modulePath = getTsgoModulePath(moduleUrl, compiler)
  const fsPath = resolveSubpath(compiler, modulePath, 'fs')
  if (!fsPath) {
    throw new Error(
      `Cannot find the ${PACKAGE_NAMES[compiler]} filesystem API from ${modulePath}.`,
    )
  }
  return require(fsPath)
}

function getTsgoModulePath(
  moduleUrl: string,
  compiler: NativeCompiler,
): string {
  try {
    if (!moduleUrl.startsWith('file://')) throw new Error('Expected file://')
    return fileURLToPath(moduleUrl)
  } catch (cause) {
    throw new Error(
      compiler === 'tsrs'
        ? "The `tsrs.moduleUrl` option must be a valid file:// URL. Use `import.meta.resolve('tsrs')`."
        : "The `tsgo.moduleUrl` option must be a valid file:// URL. Use `import.meta.resolve('typescript')` or `import.meta.resolve('typescript-next')`.",
      { cause },
    )
  }
}
