import { createDebug } from 'obug'
import { createDtsOnlyPlugin } from './dts-only.ts'
import {
  createBareImportPlugin,
  createFakeJsPlugin,
  type DeclarationResolutions,
} from './fake-js/index.ts'
import { createGeneratePlugin } from './generate.ts'
import {
  resolveOptions,
  type Logger,
  type Options,
  type TscOptions,
} from './options.ts'
import { createDtsResolvePlugin } from './resolver.ts'
import type { Plugin } from 'rolldown'

const debug = createDebug('rolldown-plugin-dts:options')

export function dts(options: Options = {}): Plugin[] {
  debug('resolving dts options')
  const resolved = resolveOptions(options)
  debug('resolved dts options %o', resolved)

  const resolutions: DeclarationResolutions | undefined =
    !resolved.dtsOnly && !resolved.sideEffects ? new Map() : undefined
  return [
    resolved.dtsOnly && createDtsOnlyPlugin(resolved),
    createGeneratePlugin(resolved),
    createDtsResolvePlugin({ ...resolved, resolutions }),
    createFakeJsPlugin(resolved),
    resolutions && createBareImportPlugin(resolutions),
  ].filter((plugin) => !!plugin)
}

export {
  createFakeJsPlugin,
  createGeneratePlugin,
  resolveOptions,
  type Logger,
  type Options,
  type TscOptions,
}
export type { CustomLanguage } from './custom-language.ts'
export type { Generator, GeneratorResult } from './generator/index.ts'
