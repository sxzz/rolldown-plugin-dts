import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { normalizePath } from '@sxzz/test-utils'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import { dts, type Options } from '../../src/index.ts'
import { fixture, rolldownBuild, takeWarnings } from '../utils.ts'
import type { InputOption, OutputOptions, RolldownOutput } from 'rolldown'

async function build(
  input: InputOption,
  options: Options = {},
  inputOptions: Parameters<typeof rolldownBuild>[2] = {},
  outputOptions: OutputOptions = {},
) {
  const result = await rolldownBuild(
    input,
    [dts({ dtsOnly: true, ...options })],
    inputOptions,
    outputOptions,
  )
  return { ...result, warnings: takeWarnings() }
}

/**
 * Type checks a consumer of the bundled declarations, to prove the rewritten
 * augmentations are actually applied.
 */
async function typecheckConsumer(
  chunks: RolldownOutput['output'],
  consumer: string,
): Promise<string[]> {
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), 'rolldown-plugin-dts-')),
  )
  try {
    for (const chunk of chunks) {
      if (chunk.type !== 'chunk') continue
      const file = path.join(dir, 'dist', chunk.fileName)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, chunk.code)
    }
    const consumerFile = path.join(dir, 'consumer.ts')
    await writeFile(consumerFile, consumer)

    const program = ts.createProgram([consumerFile], {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      module: ts.ModuleKind.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    })
    return ts
      .getPreEmitDiagnostics(program)
      .map(
        (diagnostic) =>
          `${diagnostic.file ? path.relative(dir, diagnostic.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`,
      )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('module augmentation', () => {
  test('targets the same chunk', async () => {
    const root = fixture('fake-js/module-augmentation/issue')
    const { chunks, snapshot, warnings } = await build(
      path.join(root, 'index.ts'),
      { tsconfig: path.join(root, 'tsconfig.json') },
    )
    expect(warnings).toEqual([])
    expect(snapshot).toMatchSnapshot()

    const diagnostics = await typecheckConsumer(
      chunks,
      `
import { createFoo } from './dist/index.js'
const foo = createFoo()
export const values: [string, string, number] = [foo.foo, foo.bar, foo.baz]
`,
    )
    expect(diagnostics).toEqual([])
  })

  const multiInput = {
    index: fixture('fake-js/module-augmentation/multi/index.ts'),
    'plugins/a': fixture('fake-js/module-augmentation/multi/plugins/a.ts'),
    'plugins/b': fixture('fake-js/module-augmentation/multi/plugins/b.ts'),
  }
  const multiConsumer = `
import { define } from './dist/index.js'
import { pluginA } from './dist/plugins/a.js'
import { pluginB } from './dist/plugins/b.js'
export const options = pluginB(pluginA(define({ base: true, a: true, b: true })))
`

  test('targets another entry', async () => {
    // An entry imported by another entry stays an entry chunk instead of
    // moving into a shared chunk with renamed exports.
    const { chunks, snapshot, warnings } = await build(
      multiInput,
      {},
      { preserveEntrySignatures: 'allow-extension' },
    )
    expect(warnings).toEqual([])
    expect(snapshot).toMatchSnapshot()
    expect(await typecheckConsumer(chunks, multiConsumer)).toEqual([])
  })

  test.each([true, false])(
    'targets an entry re-exporting a shared chunk (minifyInternalExports: %s)',
    async (minifyInternalExports) => {
      // By default the declarations of an entry imported by another entry move
      // into a shared chunk, which the entry re-exports. The entry is preferred
      // over the shared chunk even when it exports the names unchanged.
      const { chunks, snapshot, warnings } = await build(
        multiInput,
        {},
        {},
        { minifyInternalExports },
      )
      expect(warnings).toEqual([])
      expect(snapshot).toMatchSnapshot()
      expect(await typecheckConsumer(chunks, multiConsumer)).toEqual([])
    },
  )

  test('does not target an entry exporting another declaration of the name', async () => {
    const root = fixture('fake-js/module-augmentation/origin')
    const { snapshot, warnings } = await build({
      index: path.join(root, 'index.ts'),
      plugin: path.join(root, 'plugin.ts'),
    })
    expect(snapshot).toContain('declare module "./shared.js"')
    expect(warnings).toEqual([
      expect.stringContaining(
        `no chunk exports \`Options\` of ${normalizePath(
          path.join(root, 'shared.d.ts'),
        )}`,
      ),
    ])
  })

  test('uses the JS extension of the declaration chunk', async () => {
    const { chunks, warnings } = await build(
      multiInput,
      {},
      {},
      { entryFileNames: '[name].mjs' },
    )
    expect(warnings).toEqual([])
    for (const fileName of ['plugins/a.d.mts', 'plugins/b.d.mts']) {
      const plugin = chunks.find((chunk) => chunk.fileName === fileName)
      expect(plugin?.type === 'chunk' && plugin.code).toContain(
        'declare module "../index.mjs"',
      )
    }
  })

  test('targets a package bundled from node_modules', async () => {
    const { chunks, snapshot, warnings } = await build(
      fixture('fake-js/module-augmentation/pkg/index.ts'),
    )
    expect(warnings).toEqual([])
    expect(snapshot).toMatchSnapshot()

    const diagnostics = await typecheckConsumer(
      chunks,
      `
import type { StoreMutators } from './dist/index.js'
declare const mutators: StoreMutators<string, number>
export const devtools: number = mutators['aug-pkg/devtools'].devtools
`,
    )
    expect(diagnostics).toEqual([])
  })

  describe('shared chunk binding the augmented name twice', () => {
    const root = fixture('fake-js/module-augmentation/conflict')
    const input = { a: path.join(root, 'a.ts'), b: path.join(root, 'b.ts') }

    test('minifyInternalExports: true', async () => {
      const { snapshot, warnings } = await build(input)
      expect(snapshot).toContain('declare module "./one.js"')
      expect(snapshot).toContain('declare module "./two.js"')
      expect(warnings).toEqual([
        expect.stringContaining('no chunk exports `Foo` of'),
        expect.stringContaining('no chunk exports `Foo` of'),
      ])
    })

    test('minifyInternalExports: false', async () => {
      const { chunks, snapshot, warnings } = await build(
        input,
        {},
        {},
        { minifyInternalExports: false },
      )
      // `Foo` of `one.ts` is bound to `Foo$1` in the shared chunk, which
      // exports `Foo` of `two.ts` as `Foo`
      expect(snapshot).toMatchSnapshot()
      expect(warnings).toEqual([
        expect.stringContaining(
          `no chunk exports \`Foo\` of ${normalizePath(path.join(root, 'one.d.ts'))}`,
        ),
      ])
      expect(
        await typecheckConsumer(
          chunks,
          `
import { a } from './dist/a.js'
export const two: Parameters<typeof a>[1] = { two: '', a: 1 }
`,
        ),
      ).toEqual([])
    })
  })

  test('shared chunk exporting another declaration under the augmented name', async () => {
    const root = fixture('fake-js/module-augmentation/alias')
    const { chunks, snapshot, warnings } = await build(
      { a: path.join(root, 'a.ts'), b: path.join(root, 'b.ts') },
      {},
      {},
      { minifyInternalExports: false },
    )
    // `other.ts` exports `X as Foo`, the shared chunk exports it as `X`
    expect(snapshot).toMatchSnapshot()
    expect(warnings).toEqual([
      expect.stringContaining(
        `no chunk exports \`Foo\` of ${normalizePath(path.join(root, 'other.d.ts'))}`,
      ),
    ])
    expect(
      await typecheckConsumer(
        chunks,
        `
import { a } from './dist/a.js'
export const foo: Parameters<typeof a>[0] = { foo: '', a: '' }
`,
      ),
    ).toEqual([])
  })

  test('rejects augmenting a package bundled from node_modules', async () => {
    await expect(
      build(fixture('fake-js/module-augmentation/pkg/inlined.ts')),
    ).rejects.toThrow(
      /`declare module "aug-pkg\/vanilla"` in .+ augments a package that is bundled into the output .+ Mark the package as external\./,
    )
  })

  test('keeps augmenting a package that is not bundled', async () => {
    const { snapshot, warnings } = await build(
      fixture('fake-js/module-augmentation/pkg/not-bundled.ts'),
    )
    expect(warnings).toEqual([])
    expect(snapshot).toContain('declare module "aug-pkg/vanilla"')
  })

  test('keeps augmentations that cannot be redirected', async () => {
    const root = fixture('fake-js/module-augmentation/kept')
    const { snapshot, warnings } = await build(path.join(root, 'index.ts'))
    expect(snapshot).toMatchSnapshot()

    const dir = `${normalizePath(root)}/`
    expect(warnings.map((warning) => warning.replaceAll(dir, '')))
      .toMatchInlineSnapshot(`
        [
          "\`declare module "./missing.js"\` in index.d.ts cannot be resolved and is kept as-is.",
          "\`declare module "./foo.js"\` in index.d.ts is kept as-is: no chunk exports \`Foo\` of foo.d.ts under the same name.",
          "\`declare module "./foo.js"\` in index.d.ts is kept as-is: no chunk exports \`Hidden\` of foo.d.ts under the same name.",
          "\`declare module "./unused.js"\` in index.d.ts is kept as-is: unused.d.ts is not bundled into any chunk.",
        ]
      `)
  })

  test('keeps augmentations of renamed shared chunk exports', async () => {
    const root = fixture('fake-js/module-augmentation/shared')
    const input = {
      a: path.join(root, 'a.ts'),
      b: path.join(root, 'b.ts'),
    }

    const minified = await build(input)
    expect(minified.snapshot).toContain('declare module "./shared.js"')
    expect(minified.warnings).toEqual([
      expect.stringContaining('no chunk exports `Shared`'),
    ])

    const { chunks, warnings } = await build(
      input,
      {},
      {},
      { minifyInternalExports: false },
    )
    expect(warnings).toEqual([])
    const shared = chunks.find((chunk) => chunk.fileName.startsWith('shared-'))!
    const a = chunks.find((chunk) => chunk.fileName === 'a.d.ts')
    expect(a?.type === 'chunk' && a.code).toContain(
      `declare module "./${shared.fileName.replace('.d.ts', '.js')}"`,
    )
  })
})
