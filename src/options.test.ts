import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { styleText } from 'node:util'
import { normalizePath } from '@sxzz/test-utils'
import { afterEach, describe, expect, test } from 'vitest'
import { createLogger, fixture, takeWarnings } from '../tests/utils.ts'
import {
  createGenerator,
  TsgoCliGenerator,
  TsgoGenerator,
} from './generator/index.ts'
import { resolveOptions, type Options } from './options.ts'
import { mockRequire } from './utils/require.ts'
import type { CustomLanguage } from './custom-language.ts'
import type { Generator } from './index.ts'

const realRequire = createRequire(import.meta.url)

const MOCK_ROOT = path.join(path.parse(import.meta.dirname).root, 'mock')
const TYPESCRIPT_MODULE_PATH = path.join(
  MOCK_ROOT,
  'typescript/lib/typescript.js',
)
const TYPESCRIPT_MODULE_URL = pathToFileURL(TYPESCRIPT_MODULE_PATH).href
const TYPESCRIPT_PACKAGE_JSON_PATH = path.join(
  MOCK_ROOT,
  'typescript/package.json',
)
const TYPESCRIPT_API_PATH = path.join(
  MOCK_ROOT,
  'typescript/dist/api/async/api.js',
)
const TYPESCRIPT_EXE_PATH_MODULE = path.join(
  MOCK_ROOT,
  'typescript/lib/getExePath.js',
)
const TSGO_EXE = path.join(MOCK_ROOT, 'tsgo')
const CUSTOM_MODULE_PATH = path.join(MOCK_ROOT, 'xxx/lib/index.js')
const CUSTOM_MODULE_URL = pathToFileURL(CUSTOM_MODULE_PATH).href
const CUSTOM_API_PATH = path.join(MOCK_ROOT, 'xxx/dist/api/async/api.js')
const CUSTOM_PACKAGE_JSON_PATH = path.join(MOCK_ROOT, 'xxx/package.json')

type PackageVersion = 6 | 7 | 'api' | 'next' | false
type Installed = [ts: PackageVersion, custom: PackageVersion]

function getVersion(version: Exclude<PackageVersion, false>): string {
  if (version === 6) return '6.0.0'
  if (version === 7) return '7.0.2'
  if (version === 'api') return '6.0.0'
  return '7.1.2'
}

function isCustomPath(paths: string[] | undefined): boolean {
  const customRoot = normalizePath(path.join(MOCK_ROOT, 'xxx'))
  return !!paths?.some((value) => {
    const normalized = normalizePath(value)
    return normalized === customRoot || normalized.startsWith(`${customRoot}/`)
  })
}

function mockInstalled([ts, custom]: Installed) {
  const fake = ((rawId: string) => {
    const id = normalizePath(rawId)
    switch (id) {
      case 'typescript': {
        if (!ts) throw new Error(`Cannot find module 'typescript'`)
        return ts === 6 || ts === 'api' ? { createProgram() {} } : {}
      }
      case normalizePath(TYPESCRIPT_MODULE_PATH):
        if (!ts) throw new Error(`Cannot find module '${id}'`)
        return ts === 6 || ts === 'api' ? { createProgram() {} } : {}
      case normalizePath(CUSTOM_MODULE_PATH):
        if (!custom) throw new Error(`Cannot find module '${id}'`)
        return custom === 6 || custom === 'api' ? { createProgram() {} } : {}
      case normalizePath(TYPESCRIPT_EXE_PATH_MODULE):
        return () => TSGO_EXE
      case 'typescript/package.json':
      case normalizePath(TYPESCRIPT_PACKAGE_JSON_PATH): {
        if (!ts) throw new Error(`Cannot find module '${id}'`)
        return { version: getVersion(ts) }
      }
      case normalizePath(CUSTOM_PACKAGE_JSON_PATH): {
        if (!custom) throw new Error(`Cannot find module '${id}'`)
        return { version: getVersion(custom) }
      }
    }
    const apiSource =
      id === normalizePath(TYPESCRIPT_API_PATH)
        ? 'typescript'
        : id === normalizePath(CUSTOM_API_PATH)
          ? 'xxx'
          : undefined
    if (apiSource) {
      const installed = apiSource === 'typescript' ? ts : custom
      return {
        API: class {},
        Program:
          installed === 'api' || installed === 'next'
            ? class {
                getDeclarationEmit() {}
              }
            : class {},
      }
    }
    // vue / Volar related modules are loaded for real
    return realRequire(rawId)
  }) as NodeJS.Require
  fake.resolve = ((id: string, options?: { paths?: string[] }) => {
    if (id === 'typescript') {
      if (!ts) throw new Error(`Cannot find module '${id}'`)
      return TYPESCRIPT_MODULE_PATH
    }
    if (id === 'typescript/package.json') {
      if (isCustomPath(options?.paths)) return CUSTOM_PACKAGE_JSON_PATH
      if (!ts) throw new Error(`Cannot find module '${id}'`)
      return TYPESCRIPT_PACKAGE_JSON_PATH
    }
    if (id === 'typescript/async') {
      const isCustom = isCustomPath(options?.paths)
      const installed = isCustom ? custom : ts
      if (!installed || installed === 6) {
        throw new Error(`Cannot find module '${id}'`)
      }
      return isCustom ? CUSTOM_API_PATH : TYPESCRIPT_API_PATH
    }
    return realRequire.resolve(id, options)
  }) as NodeJS.RequireResolve
  mockRequire(fake)
}

afterEach(() => mockRequire())

const TSCONFIG = 'tests/fixtures/fake-js/declarations/basic.tsconfig.json'

const volarLanguage: CustomLanguage = {
  extensionPatterns: [/\.svelte$/],
  volarTypeScript: {} as any,
  createVolarPlugins: () => [],
}
const plainLanguage: CustomLanguage = {
  extensionPatterns: [/\.svg$/],
}

interface Fixture {
  installed?: Installed
  isolatedDecl?: boolean
  oxc?: Options['oxc']
  tsc?: Options['tsc']
  customLanguages?: Options['customLanguages']
  tsgo?: Options['tsgo']
  generator?: Options['generator']
  tsconfig?: string
  expected: string
  isThrow?: boolean
  /** A warning that resolving the options emits */
  warning?: string
}

function formatTitle(fixture: Fixture): string {
  const [ts, custom] = fixture.installed ?? [6, false]
  const env = [ts ? `ts${ts}` : 'no-ts', custom && 'custom']
    .filter(Boolean)
    .join('+')

  const parts = [env]
  if (fixture.isolatedDecl) parts.push('isolatedDecl')
  if (fixture.oxc !== undefined)
    parts.push(`oxc=${JSON.stringify(fixture.oxc)}`)
  if (fixture.tsc !== undefined)
    parts.push(`tsc=${JSON.stringify(fixture.tsc)}`)
  if (fixture.customLanguages)
    parts.push(
      `langs=[${fixture.customLanguages
        .map((lang) => (lang === volarLanguage ? 'volar' : 'plain'))
        .join(',')}]`,
    )
  if (fixture.tsgo !== undefined)
    parts.push(`tsgo=${JSON.stringify(fixture.tsgo)}`)
  if (fixture.generator) parts.push(`generator=${fixture.generator}`)
  if (fixture.tsconfig) parts.push('tsconfig')

  const result = fixture.isThrow
    ? `throws "${fixture.expected}"`
    : fixture.expected
  return `${parts.join(' ')} => ${result}`
}

describe('TypeScript 7.0 CLI backend (deprecated)', () => {
  test.each([undefined, 'tsgo' as const])(
    'uses the tsgo CLI with a deprecation warning (generator=%s)',
    (generator) => {
      mockInstalled([7, false])
      const resolved = resolveOptions({
        tsconfig: TSCONFIG,
        generator,
        logger: createLogger(),
      })
      expect(resolved.generator).toBe('tsgo')
      expect(resolved.tsgo.path).toBe(TSGO_EXE)
      expect(takeWarnings()).toEqual([expect.stringContaining('deprecated')])
      expect(createGenerator(resolved, () => undefined)).toBeInstanceOf(
        TsgoCliGenerator,
      )
    },
  )

  test('requires a tsconfig file', () => {
    mockInstalled([7, false])
    expect(() => resolveOptions({ tsconfig: false })).toThrow(
      'The `tsgo` generator requires a tsconfig file',
    )
  })

  test('warns when options of a generator that is not inferred are ignored', () => {
    mockInstalled([7, false])
    resolveOptions({
      tsconfig: TSCONFIG,
      tsrs: { runExternalCode: true },
      logger: createLogger(),
    })
    expect(takeWarnings()).toEqual([
      "The `tsrs` options are ignored because the inferred generator is `tsgo`. Set `generator: 'tsrs'` to apply them, or `generator: 'tsgo'` to silence this warning.",
      expect.stringContaining('TypeScript 7.0 is deprecated'),
    ])

    resolveOptions({ tsconfig: TSCONFIG, tsrs: {}, logger: createLogger() })
    expect(takeWarnings()).toEqual([
      expect.stringContaining('TypeScript 7.0 is deprecated'),
    ])

    resolveOptions({
      tsconfig: TSCONFIG,
      generator: 'oxc',
      tsgo: { vfs: true },
      logger: createLogger(),
    })
    expect(takeWarnings()).toEqual([])
  })

  test('does not support custom languages', () => {
    mockInstalled([7, false])
    expect(() =>
      resolveOptions({
        tsconfig: TSCONFIG,
        customLanguages: [plainLanguage],
        logger: createLogger(),
      }),
    ).toThrow('does not support custom languages')
  })

  test('still rejects the tsc generator', () => {
    mockInstalled([7, false])
    expect(() => resolveOptions({ tsconfig: false, generator: 'tsc' })).toThrow(
      'classic TypeScript API required by tsc',
    )
  })

  test('prefers oxc with isolatedDeclarations', () => {
    mockInstalled([7, false])
    expect(
      resolveOptions({
        tsconfig: false,
        compilerOptions: { isolatedDeclarations: true },
      }).generator,
    ).toBe('oxc')
  })

  test('TypeScript 7.1 does not use the CLI backend', () => {
    mockInstalled(['next', false])
    const resolved = resolveOptions({
      tsconfig: TSCONFIG,
      logger: createLogger(),
    })
    expect(resolved.tsgo.path).toBeUndefined()
    expect(takeWarnings()).toEqual([])
    expect(createGenerator(resolved, () => undefined)).toBeInstanceOf(
      TsgoGenerator,
    )
  })
})

describe('resolve generator', () => {
  test('rejects `typecheck` with oxc', () => {
    expect(() =>
      resolveOptions({ generator: 'oxc', tsconfig: TSCONFIG, typecheck: true }),
    ).toThrow('The `typecheck` option is not supported by the `oxc` generator')
  })

  test('preserves a custom generator without compiler inference', () => {
    mockInstalled([false, false])
    const generator: Generator = {
      emit: () => ({ code: '' }),
    }

    expect(resolveOptions({ generator, tsconfig: false }).generator).toBe(
      generator,
    )
  })

  test('resolves tsc.incremental from compiler options and allows overrides', () => {
    mockInstalled([6, false])
    expect(
      resolveOptions({
        tsconfig: false,
        compilerOptions: { incremental: true },
      }).tsc.incremental,
    ).toBe(true)
    expect(
      resolveOptions({
        tsconfig: false,
        compilerOptions: { incremental: true },
        tsc: { incremental: false },
      }).tsc.incremental,
    ).toBe(false)
  })

  const fixtures: Fixture[] = [
    //#region inference (no custom language)
    { expected: 'tsc' }, // TS 6 installed by default
    { installed: [6, false], expected: 'tsc' },
    // A custom module does not participate in inference.
    { installed: [6, 'next'], expected: 'tsc' },
    {
      installed: [false, 'next'],
      expected: 'TypeScript is not installed',
      isThrow: true,
    },
    {
      installed: [false, false],
      expected: 'TypeScript is not installed',
      isThrow: true,
    },
    { installed: ['next', false], tsconfig: TSCONFIG, expected: 'tsgo' },
    // API capability, rather than the package version, selects tsgo.
    { installed: ['api', false], tsconfig: TSCONFIG, expected: 'tsgo' },
    {
      installed: ['next', false],
      expected: 'The `tsgo` generator requires a tsconfig file',
      isThrow: true,
    },
    //#endregion

    //#region isolatedDeclarations inference
    { installed: [false, false], isolatedDecl: true, expected: 'oxc' },
    { isolatedDecl: true, expected: 'oxc' },
    // isolatedDeclarations takes priority over native compiler inference
    { installed: ['next', 'next'], isolatedDecl: true, expected: 'oxc' },
    //#endregion

    //#region generator settings do not select the generator
    { oxc: {}, expected: 'tsc' },
    {
      oxc: { stripInternal: true },
      expected: 'tsc',
      warning:
        'The `oxc` options are ignored because the inferred generator is `tsc`',
    },
    { tsgo: {}, expected: 'tsc' },
    {
      tsgo: { path: '/bin/tsgo' },
      expected: 'tsc',
      warning:
        'The `tsgo` options are ignored because the inferred generator is `tsc`',
    },
    {
      tsgo: { vfs: true },
      expected: 'tsc',
      warning:
        'The `tsgo` options are ignored because the inferred generator is `tsc`',
    },
    {
      installed: [6, 'next'],
      tsgo: { moduleUrl: CUSTOM_MODULE_URL },
      expected: 'tsc',
      warning:
        'The `tsgo` options are ignored because the inferred generator is `tsc`',
    },
    {
      installed: ['next', false],
      tsc: { parallel: true },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    { oxc: {}, isolatedDecl: true, expected: 'oxc' },
    // Native compiler inference still applies with tsgo settings present.
    {
      installed: ['next', false],
      tsgo: { path: '/bin/tsgo' },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    //#endregion

    //#region explicit generator
    { generator: 'tsc', expected: 'tsc' },
    {
      installed: [false, false],
      generator: 'tsc',
      expected: 'TypeScript is not installed',
      isThrow: true,
    },
    {
      installed: [7, false],
      generator: 'tsc',
      expected: 'does not provide the classic TypeScript API required by tsc',
      isThrow: true,
    },
    // explicit generator takes priority over inference
    { generator: 'tsc', isolatedDecl: true, expected: 'tsc' },
    {
      generator: 'tsc',
      tsc: {
        build: true,
        incremental: true,
        eager: true,
        newContext: true,
      },
      expected: 'tsc',
    },
    { installed: [false, false], generator: 'oxc', expected: 'oxc' },
    { generator: 'oxc', expected: 'oxc' },
    { installed: [7, 'next'], generator: 'oxc', expected: 'oxc' },
    { generator: 'oxc', oxc: { stripInternal: true }, expected: 'oxc' },
    {
      installed: ['next', false],
      generator: 'tsgo',
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    {
      installed: ['next', 'next'],
      generator: 'tsgo',
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    {
      installed: [7, 'next'],
      generator: 'tsgo',
      tsgo: { moduleUrl: CUSTOM_MODULE_URL },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    {
      installed: [6, 'next'],
      generator: 'tsgo',
      tsgo: { moduleUrl: CUSTOM_MODULE_URL },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    {
      installed: [6, 7],
      generator: 'tsgo',
      tsgo: { moduleUrl: CUSTOM_MODULE_URL },
      tsconfig: TSCONFIG,
      expected: 'The selected TypeScript version does not support tsgo',
      isThrow: true,
    },
    {
      installed: [false, false],
      generator: 'tsgo',
      tsconfig: TSCONFIG,
      expected: 'The selected TypeScript version does not support tsgo',
      isThrow: true,
    },
    // A custom API server path still requires a package that provides the API.
    {
      installed: [6, 'next'],
      generator: 'tsgo',
      tsgo: {
        moduleUrl: CUSTOM_MODULE_URL,
        path: '/bin/custom-tsserver',
      },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    {
      installed: [false, false],
      generator: 'tsgo',
      tsgo: { path: '/bin/custom-tsserver' },
      tsconfig: TSCONFIG,
      expected: 'The selected TypeScript version does not support tsgo',
      isThrow: true,
    },
    {
      generator: 'tsgo',
      expected: 'The `tsgo` generator requires a tsconfig file',
      isThrow: true,
    },
    //#endregion

    //#region vue (Volar-based, requires tsc)
    { tsc: { vue: true }, expected: 'tsc' },
    {
      installed: [false, false],
      tsc: { vue: true },
      expected: 'TypeScript is not installed',
      isThrow: true,
    },
    {
      installed: [7, false],
      tsc: { vue: true },
      expected: 'does not provide the classic TypeScript API required by Vue',
      isThrow: true,
    },
    {
      tsc: { vue: true },
      generator: 'oxc',
      expected: 'require the `tsc` generator',
      isThrow: true,
    },
    {
      tsc: { vue: true },
      generator: 'tsgo',
      expected: 'require the `tsc` generator',
      isThrow: true,
    },
    {
      installed: ['next', false],
      tsc: { vue: true },
      generator: 'tsgo',
      expected: 'require the `tsc` generator',
      isThrow: true,
    },
    { tsc: { vue: true }, generator: 'tsc', expected: 'tsc' },
    { tsc: { vue: true, parallel: true }, expected: 'tsc' },
    { tsc: { vue: true }, isolatedDecl: true, expected: 'tsc' },
    // tsgo settings are ignored when tsc is selected
    { installed: [6, 'next'], tsc: { vue: true }, tsgo: {}, expected: 'tsc' },
    //#endregion

    //#region Volar-based custom language (requires tsc)
    { customLanguages: [volarLanguage], expected: 'tsc' },
    {
      installed: [false, false],
      customLanguages: [volarLanguage],
      expected: 'TypeScript is not installed',
      isThrow: true,
    },
    {
      installed: [7, false],
      customLanguages: [volarLanguage],
      expected:
        'does not provide the classic TypeScript API required by custom languages',
      isThrow: true,
    },
    {
      customLanguages: [volarLanguage],
      generator: 'oxc',
      expected: 'require the `tsc` generator',
      isThrow: true,
    },
    {
      customLanguages: [volarLanguage],
      generator: 'tsgo',
      expected: 'require the `tsc` generator',
      isThrow: true,
    },
    {
      customLanguages: [volarLanguage],
      tsc: { parallel: true },
      expected: 'does not support `customLanguages`',
      isThrow: true,
    },
    { customLanguages: [volarLanguage], isolatedDecl: true, expected: 'tsc' },
    {
      customLanguages: [volarLanguage, plainLanguage],
      tsc: { vue: true },
      expected: 'tsc',
    },
    //#endregion

    //#region non-Volar custom language
    { customLanguages: [plainLanguage], expected: 'tsc' },
    {
      installed: [false, false],
      customLanguages: [plainLanguage],
      expected: 'TypeScript is not installed',
      isThrow: true,
    },
    { customLanguages: [plainLanguage], isolatedDecl: true, expected: 'oxc' },
    {
      installed: ['next', false],
      customLanguages: [plainLanguage],
      tsconfig: TSCONFIG,
      expected: 'requires `tsgo.vfs: true`',
      isThrow: true,
    },
    {
      installed: ['next', false],
      customLanguages: [plainLanguage],
      tsgo: { vfs: true },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    { customLanguages: [plainLanguage], generator: 'tsc', expected: 'tsc' },
    {
      customLanguages: [plainLanguage],
      generator: 'tsc',
      tsc: { parallel: true },
      expected: 'does not support `customLanguages`',
      isThrow: true,
    },
    { customLanguages: [plainLanguage], generator: 'oxc', expected: 'oxc' },
    {
      customLanguages: [plainLanguage],
      generator: 'tsgo',
      expected: 'requires `tsgo.vfs: true`',
      isThrow: true,
    },
    {
      installed: [6, 'next'],
      customLanguages: [plainLanguage],
      generator: 'tsgo',
      tsgo: { moduleUrl: CUSTOM_MODULE_URL, vfs: true },
      tsconfig: TSCONFIG,
      expected: 'tsgo',
    },
    // tsgo settings do not select a generator.
    { customLanguages: [plainLanguage], tsgo: {}, expected: 'tsc' },
    //#endregion
  ]

  test.each(
    fixtures.map((fixture) => [formatTitle(fixture), fixture] as const),
  )(
    '%s',
    (
      _title,
      {
        installed = [6, false],
        isolatedDecl,
        oxc,
        tsc,
        customLanguages,
        tsgo,
        generator,
        tsconfig,
        expected,
        isThrow,
        warning,
      },
    ) => {
      mockInstalled(installed)
      const logger = createLogger()
      const options: Options = {
        tsconfig: tsconfig ?? false,
        compilerOptions: {
          isolatedDeclarations: isolatedDecl,
        },
        oxc,
        tsc: tsc && { ...tsc },
        // resolveOptions may push into the array (e.g. vue), so avoid
        // sharing the same array between fixtures
        customLanguages: customLanguages && [...customLanguages],
        tsgo: tsgo && { ...tsgo },
        generator,
        logger,
      }
      if (isThrow) {
        expect(() => resolveOptions(options)).toThrow(expected)
        return
      }
      const resolved = resolveOptions(options)
      expect(resolved.generator).toBe(expected)
      expect(takeWarnings()).toEqual(
        warning ? [expect.stringContaining(warning)] : [],
      )
      if (expected === 'tsgo') {
        expect(resolved.tsgo.path).toBe(tsgo?.path)
      }
      expect(resolved.tsgo.moduleUrl).toBe(
        tsgo?.moduleUrl ?? (installed[0] ? TYPESCRIPT_MODULE_URL : undefined),
      )
      expect(resolved.tsgo.vfs).toBe(tsgo?.vfs ?? false)
      expect(resolved.tsc).toStrictEqual({
        vue: typeof tsc?.vue === 'object' ? tsc.vue : tsc?.vue ? {} : false,
        build: tsc?.build ?? false,
        incremental: tsc?.incremental ?? false,
        parallel: tsc?.parallel ?? false,
        eager: tsc?.eager ?? false,
        newContext: tsc?.newContext ?? false,
      })
      if (resolved.generator === 'tsgo') {
        const version = getVersion(
          installed[tsgo?.moduleUrl === CUSTOM_MODULE_URL ? 1 : 0] as Exclude<
            PackageVersion,
            false
          >,
        )
        expect(logger.info).toHaveBeenCalledWith(
          `Emit types with ${styleText('underline', `typescript@${version}`)}`,
        )
      }
    },
  )
})

test('deprecated options map to dtsOnly', () => {
  for (const key of ['dtsInput', 'emitDtsOnly'] as const) {
    expect(
      resolveOptions({ [key]: true, logger: createLogger() }).dtsOnly,
    ).toBe(true)
    expect(takeWarnings()).toEqual([
      `The \`${key}\` option is deprecated. Use \`dtsOnly\` instead.`,
    ])
  }
})

test('dtsOnly rejects entry', () => {
  for (const options of [
    { dtsOnly: true },
    { dtsInput: true },
    { emitDtsOnly: true },
  ]) {
    expect(() =>
      resolveOptions({
        ...options,
        entry: 'src/*.ts',
        logger: createLogger(),
      }),
    ).toThrow('The `entry` option cannot be combined with `dtsOnly`')
  }
  expect(takeWarnings()).toEqual([
    'The `dtsInput` option is deprecated. Use `dtsOnly` instead.',
    'The `emitDtsOnly` option is deprecated. Use `dtsOnly` instead.',
  ])
})

describe.each([
  ['tsgo', import.meta.resolve('typescript-next')],
  ['tsrs', import.meta.resolve('tsrs')],
] as const)('%s', (compiler, moduleUrl) => {
  // The tsconfig configures content mappers.
  const options: Options = {
    generator: compiler,
    tsconfig: fixture('custom-language/content-mapper/basic/tsconfig.json'),
    dtsOnly: true,
    logger: createLogger(),
  }

  test('content mappers require external code permission', () => {
    expect(() =>
      resolveOptions({ ...options, [compiler]: { moduleUrl } }),
    ).toThrow(`${compiler}.runExternalCode`)
  })

  test('content mappers reject VFS', () => {
    expect(() =>
      resolveOptions({
        ...options,
        [compiler]: { moduleUrl, runExternalCode: true, vfs: true },
      }),
    ).toThrow(`${compiler}.vfs`)
  })
})
