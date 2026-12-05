import path from 'node:path'
import { rolldownBuild } from '@sxzz/test-utils'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LanguageContext } from '../src/custom-language.ts'
import {
  TsgoGenerator,
  type TsgoGeneratorOptions,
} from '../src/generator/tsgo.ts'
import { dts, type Options } from '../src/index.ts'
import { loadTsgoApi } from '../src/tsgo.ts'
import { fixture } from './utils.ts'

const root = fixture('tsgo-overrides')
const tsconfig = path.join(root, 'tsconfig.json')
const entry = path.join(root, 'index.ts')
const typecheckRoot = fixture('typecheck')

let generator: TsgoGenerator | undefined

afterEach(async () => {
  await generator?.dispose()
  generator = undefined
  vi.restoreAllMocks()
})

describe.each([
  ['tsgo', import.meta.resolve('typescript-next')],
  ['tsrs', import.meta.resolve('tsrs')],
] as const)('%s', (compiler, moduleUrl) => {
  const build = (options: Options, input = entry) =>
    rolldownBuild(input, [
      dts({
        generator: compiler,
        [compiler]: { moduleUrl },
        tsconfig,
        dtsOnly: true,
        ...options,
      }),
    ])

  function createGenerator(
    options: Partial<TsgoGeneratorOptions>,
  ): TsgoGenerator {
    return new TsgoGenerator({
      compiler,
      moduleUrl,
      cwd: root,
      tsconfig,
      vfs: false,
      languageContext: new LanguageContext([]),
      ...options,
    })
  }

  // An override reads the tsconfig, then replaces it in a snapshot update.
  function spyOnOverrides() {
    const api = loadTsgoApi(moduleUrl, undefined, compiler)
    return {
      read: vi.spyOn(api.API.prototype, 'readConfigFile'),
      update: vi.spyOn(api.Snapshot.prototype, 'update'),
    }
  }

  test('emits with the tsconfig on disk by default', async () => {
    const { snapshot } = await build({})
    expect(snapshot).toContain('internal')
    expect(snapshot).toContain('string | undefined')
  })

  test('applies `compilerOptions` over the tsconfig', async () => {
    const { snapshot } = await build({
      // `strict` is on in the tsconfig. Turning it off has to turn off the
      // options it implies as well.
      compilerOptions: { stripInternal: true, strict: false },
    })
    expect(snapshot).toMatchSnapshot()
    expect(snapshot).not.toContain('internal')
    expect(snapshot).not.toContain('string | undefined')
  })

  test('applies `tsconfigRaw` over the tsconfig', async () => {
    const options: Options = {
      tsconfig: path.join(typecheckRoot, 'tsconfig.json'),
      typecheck: true,
    }
    const input = path.join(typecheckRoot, 'index.ts')
    await expect(build(options, input)).rejects.toThrow(/error\.ts.*TS2322/s)
    // `unused.ts` is not imported, so only a root file brings in its error.
    await expect(
      build(
        { ...options, tsconfigRaw: { include: ['unused.ts'] } },
        path.join(typecheckRoot, 'unused.ts'),
      ),
    ).rejects.toThrow(/unused\.ts.*TS2322/s)
  })

  test('checks `noCheck` in the overridden options', async () => {
    const input = path.join(typecheckRoot, 'index.ts')
    await expect(
      build(
        {
          tsconfig: path.join(typecheckRoot, 'tsconfig.nocheck.json'),
          compilerOptions: { noCheck: false },
          typecheck: true,
        },
        input,
      ),
    ).rejects.toThrow(/error\.ts.*TS2322/s)
    await expect(
      build(
        {
          tsconfig: path.join(typecheckRoot, 'tsconfig.json'),
          compilerOptions: { noCheck: true },
          typecheck: true,
        },
        input,
      ),
    ).rejects.toThrow(
      'The `typecheck` option conflicts with `noCheck` in the `compilerOptions` option',
    )
  })

  test('reads the tsconfig as is without overrides', async () => {
    const { read, update } = spyOnOverrides()
    generator = createGenerator({ tsconfigOverrides: {}, sourcemap: false })
    await generator.init()

    const output = await generator.emit('', entry)
    expect(output.code).toContain('internal')
    expect(output.map).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    // The filesystem API is only loaded for VFS and overrides.
    expect(generator).toHaveProperty('fsModule', undefined)
  })

  test('reads the tsconfig as is when the overrides change nothing', async () => {
    const { read, update } = spyOnOverrides()
    generator = createGenerator({
      tsconfigOverrides: {
        compilerOptions: { declaration: true, strict: true },
        include: ['*.ts'],
      },
      sourcemap: false,
    })
    await generator.init()

    expect((await generator.emit('', entry)).code).toContain('internal')
    expect(read).toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  test('emits declaration maps with `sourcemap` only', async () => {
    generator = createGenerator({ sourcemap: true })
    await generator.init()

    const output = await generator.emit('', entry)
    expect(output.code).toContain('internal')
    expect(output.map).toMatchObject({ sources: [entry] })
  })

  const internal = '/** @internal */\nexport const internal = 1\n'

  test('keeps the overrides across VFS updates', async () => {
    const { update } = spyOnOverrides()
    generator = createGenerator({
      vfs: true,
      tsconfigOverrides: { compilerOptions: { stripInternal: true } },
      sourcemap: true,
    })
    await generator.init()
    // The tsconfig is only replaced here, not by the updates below.
    expect(update).toHaveBeenCalledTimes(1)

    // Every emit adds a filesystem layer with the changed file only.
    const other = path.join(root, 'other.ts')
    for (const [index, fileName] of [entry, other, entry, other].entries()) {
      const output = await generator.emit(
        `${internal}export const value${index} = ${index}\n`,
        fileName,
      )
      expect(output.code).toContain(`value${index}`)
      expect(output.code).not.toContain('internal')
      expect(output.map).toBeDefined()
    }
    expect(update).toHaveBeenCalledTimes(5)
  })

  test('applies an overridden `include` in VFS mode', async () => {
    const api = loadTsgoApi(moduleUrl, undefined, compiler)
    const getDefaultProject = vi.spyOn(
      api.Snapshot.prototype,
      'getDefaultProjectForFile',
    )
    generator = createGenerator({
      vfs: true,
      tsconfigOverrides: {
        compilerOptions: { stripInternal: true },
        include: ['index.ts', 'extra/*.ts'],
      },
    })
    await generator.init()

    // The tsconfig on disk does not include the file, so it is in the
    // requested project because of the override. On Windows, TypeScript Go
    // does not match files that only exist in the VFS against `include`, so
    // the file exists on disk.
    const output = await generator.emit(
      `${internal}export const added = 1\n`,
      path.join(root, 'extra/added.ts'),
    )
    expect(output.code).toContain('added')
    expect(output.code).not.toContain('internal')
    expect(getDefaultProject).not.toHaveBeenCalled()
  })

  test('emits declaration maps for projects loaded by VFS files', async () => {
    generator = createGenerator({
      tsconfig: path.join(root, 'tsconfig.entry.json'),
      vfs: true,
      tsconfigOverrides: { compilerOptions: { stripInternal: true } },
      sourcemap: true,
    })
    await generator.init()

    // The requested tsconfig does not include this file, so it is emitted by
    // the project of the `tsconfig.json` next to it. That project gets
    // `sourcemap`, but not the other overrides.
    const output = await generator.emit(
      `${internal}export const added = 1\n`,
      path.join(root, 'added.ts'),
    )
    expect(output.code).toContain('internal')
    expect(output.map).toBeDefined()
  })
})
