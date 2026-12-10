import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SourceMapConsumer } from '@jridgewell/source-map'
import { rolldownBuild } from '@sxzz/test-utils'
import { build, rolldown } from 'rolldown'
import { afterEach, describe, expect, test } from 'vitest'
import { dts, type Generator } from '../src/index.ts'

const tsgoModuleUrl = import.meta.resolve('typescript-next')

const tempDirs: string[] = []

async function createTempProject(
  files: Record<string, string>,
): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rolldown-plugin-dts-unb-'))
  tempDirs.push(dir)
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath)
    await mkdir(path.dirname(fullPath), { recursive: true })
    await writeFile(fullPath, content)
  }
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('bundle: false (unbundled dts)', () => {
  test('emits declarations alongside JS chunks with preserveModules', async () => {
    const dir = await createTempProject({
      'src/a.ts': 'export interface Foo {\n  x: number\n}\n',
      'src/b.ts':
        "import type { Foo } from './a.js'\nexport const bar: Foo = { x: 1 }\n",
    })

    const { chunks } = await rolldownBuild(
      {
        a: path.join(dir, 'src/a.ts'),
        b: path.join(dir, 'src/b.ts'),
      },
      [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].js',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'a.d.ts',
      'a.js',
      'b.d.ts',
      'b.js',
    ])
    expect(byName.get('a.d.ts')).toContain('export interface Foo')
    expect(byName.get('b.d.ts')).toContain('import type { Foo } from "./a.js"')
    expect(byName.get('b.d.ts')).toContain('export declare const bar: Foo')
  })

  test.each([
    ['.mjs', '.d.mts', '.mjs'],
    ['.cjs', '.d.cts', '.cjs'],
  ] as const)(
    'rewrites relative import/export extensions for %s output',
    async (jsExt, dtsExt, expectedImportExt) => {
      const dir = await createTempProject({
        'src/a.ts': 'export interface Foo { x: number }\n',
        'src/sub/index.ts': 'export type Bar = string\n',
        'src/b.ts': [
          "import type { Foo } from './a'",
          "export { type Foo as ReFoo } from './a.ts'",
          "export * from './sub'",
          "export type Inline = import('./a.js').Foo",
          'export const bar: Foo = { x: 1 }',
          '',
        ].join('\n'),
      })

      const { chunks } = await rolldownBuild(
        {
          a: path.join(dir, 'src/a.ts'),
          'sub/index': path.join(dir, 'src/sub/index.ts'),
          b: path.join(dir, 'src/b.ts'),
        },
        [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
        { cwd: dir },
        {
          format: 'es',
          preserveModules: true,
          preserveModulesRoot: path.join(dir, 'src'),
          entryFileNames: `[name]${jsExt}`,
        },
      )

      const byName = new Map(
        chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
      )
      expect([...byName.keys()].toSorted()).toEqual(
        [
          `a${dtsExt}`,
          `a${jsExt}`,
          `b${dtsExt}`,
          `b${jsExt}`,
          `sub/index${dtsExt}`,
          `sub/index${jsExt}`,
        ].toSorted(),
      )

      const bDts = String(byName.get(`b${dtsExt}`))
      expect(bDts).toContain(`from "./a${expectedImportExt}"`)
      expect(bDts).toContain(`from "./sub/index${expectedImportExt}"`)
      expect(bDts).toContain(`import("./a${expectedImportExt}").Foo`)
      expect(bDts).not.toContain('.ts')
    },
  )

  test('respects custom entryFileNames function returning a dts extension', async () => {
    const dir = await createTempProject({
      'src/a.ts': 'export interface Foo { x: number }\n',
      'src/b.ts':
        "import type { Foo } from './a'\nexport const bar: Foo = { x: 1 }\n",
    })

    const { chunks } = await rolldownBuild(
      {
        a: path.join(dir, 'src/a.ts'),
        b: path.join(dir, 'src/b.ts'),
      },
      [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: (chunk) =>
          chunk.name.endsWith('.d') ? '[name].d.mts' : '[name].js',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'a.d.mts',
      'a.js',
      'b.d.mts',
      'b.js',
    ])
    expect(byName.get('b.d.mts')).toContain('from "./a.mjs"')
  })

  test('dtsOnly strips JS chunks and emits only declarations', async () => {
    const dir = await createTempProject({
      'src/a.ts': 'export const a: number = 1\n',
      'src/b.ts': "import { a } from './a'\nexport const b: number = a + 1\n",
    })

    const { chunks } = await rolldownBuild(
      {
        a: path.join(dir, 'src/a.ts'),
        b: path.join(dir, 'src/b.ts'),
      },
      [
        dts({
          bundle: false,
          dtsOnly: true,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].cjs',
        sourcemap: true,
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual(['a.d.cts', 'b.d.cts'])
    expect(byName.get('a.d.cts')).toContain('export declare const a: number')
    expect(byName.get('b.d.cts')).toContain('export declare const b: number')
  })

  test('dtsOnly handles pre-named .d.cts output without filename collision', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const x: number = 1\n',
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [
        dts({
          bundle: false,
          dtsOnly: true,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].d.cts',
      },
    )

    expect(chunks.map((c) => c.fileName)).toEqual(['index.d.cts'])
    const dtsAsset = chunks.find((c) => c.fileName === 'index.d.cts')
    expect(dtsAsset?.type).toBe('asset')
    if (dtsAsset?.type === 'asset') {
      expect(dtsAsset.source).toContain('export declare const x: number')
    }
  })

  test('discovers and emits type-only local imports not in JS graph', async () => {
    const dir = await createTempProject({
      'src/deep.ts': 'export type Deep = { ok: boolean }\n',
      'src/types.ts':
        "import type { Deep } from './deep'\nexport interface Foo { deep: Deep }\n",
      'src/index.ts':
        "import type { Foo } from './types'\nexport const value: Foo = { deep: { ok: true } }\n",
    })

    const { chunks } = await rolldownBuild(
      path.join(dir, 'src/index.ts'),
      [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].mjs',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'deep.d.mts',
      'index.d.mts',
      'index.mjs',
      'types.d.mts',
    ])
    expect(byName.get('index.d.mts')).toContain('from "./types.mjs"')
    expect(byName.get('types.d.mts')).toContain('from "./deep.mjs"')
    expect(byName.get('deep.d.mts')).toContain('export type Deep')
  })

  test('reuses existing adjacent .d.ts when emitJs is enabled', async () => {
    const dir = await createTempProject({
      'src/a.js': 'export const a = 1\n',
      'src/a.d.ts': 'export declare const a: 1 /* handwritten */\n',
      'src/b.js': '/** @type {number} */\nexport const b = 2\n',
    })

    const { chunks } = await rolldownBuild(
      {
        a: path.join(dir, 'src/a.js'),
        b: path.join(dir, 'src/b.js'),
      },
      [
        dts({
          bundle: false,
          generator: 'tsc',
          tsc: { newContext: true },
          emitJs: true,
          compilerOptions: { allowJs: true },
          tsconfig: false,
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].js',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect(byName.get('a.d.ts')).toContain('/* handwritten */')
    expect(byName.get('b.d.ts')).toContain('export const b: number')
  })

  test('emits valid declaration source maps when sourcemap is enabled', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const answer: number = 42\n',
    })
    const outDir = path.join(dir, 'dist')

    await build({
      input: { index: path.join(dir, 'src/index.ts') },
      cwd: dir,
      plugins: [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
          sourcemap: true,
        }),
      ],
      output: {
        dir: outDir,
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].mjs',
      },
      write: true,
    })

    const dtsContent = await readFile(path.join(outDir, 'index.d.mts'), 'utf8')
    expect(dtsContent).toContain('//# sourceMappingURL=index.d.mts.map')

    const mapRaw = await readFile(path.join(outDir, 'index.d.mts.map'), 'utf8')
    const map = JSON.parse(mapRaw)
    const consumer = new SourceMapConsumer(map)
    expect(consumer.version).toBe(3)
    expect(consumer.file).toBe('index.d.mts')
    expect(consumer.sources).toEqual(['../src/index.ts'])
    expect(consumer.sourcesContent).toBeUndefined()

    const mappings: unknown[] = []
    consumer.eachMapping((m) => mappings.push(m))
    expect(mappings.length).toBeGreaterThan(0)
  })

  test('does not emit declaration sourcemaps when dts sourcemap is false', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const answer: number = 42\n',
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
          sourcemap: false,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        sourcemap: true,
      },
    )

    expect(chunks.map((c) => c.fileName).toSorted()).toEqual([
      'index.d.ts',
      'index.js',
      'index.js.map',
    ])
    const dtsAsset = chunks.find((c) => c.fileName === 'index.d.ts')
    expect(dtsAsset?.type).toBe('asset')
    if (dtsAsset?.type === 'asset') {
      expect(dtsAsset.source).not.toContain('sourceMappingURL')
    }
  })

  test('supports entry glob filtering', async () => {
    const dir = await createTempProject({
      'src/public.ts': 'export const pub: number = 1\n',
      'src/internal.ts': 'export const priv: number = 2\n',
    })

    const { chunks } = await rolldownBuild(
      {
        public: path.join(dir, 'src/public.ts'),
        internal: path.join(dir, 'src/internal.ts'),
      },
      [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
          entry: ['src/*.ts', '!src/internal.ts'],
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
      },
    )

    expect(chunks.map((c) => c.fileName).toSorted()).toEqual([
      'internal.js',
      'public.d.ts',
      'public.js',
    ])
  })

  test('supports cjs output format directly without a second pass', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const x: number = 1\n',
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
      { cwd: dir },
      {
        format: 'cjs',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].cjs',
      },
    )

    expect(chunks.map((c) => c.fileName).toSorted()).toEqual([
      'index.cjs',
      'index.d.cts',
    ])
  })

  test('supports custom generator lifecycle', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const x = 1\n',
    })

    const calls: string[] = []
    const generator: Generator = {
      init() {
        calls.push('init')
      },
      addFile(_code, fileName) {
        calls.push(`addFile:${path.basename(fileName)}`)
      },
      emit(_code, fileName) {
        calls.push(`emit:${path.basename(fileName)}`)
        return { code: 'export declare const x: 1;\n' }
      },
      dispose() {
        calls.push('dispose')
      },
    }

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [dts({ bundle: false, generator, tsconfig: false, cwd: dir })],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
      },
    )

    const dtsAsset = chunks.find((c) => c.fileName === 'index.d.ts')
    expect(dtsAsset?.type === 'asset' && dtsAsset.source).toBe(
      'export declare const x: 1;\n',
    )
    expect(calls).toEqual([
      'init',
      'addFile:index.ts',
      'emit:index.ts',
      'dispose',
    ])
  })

  test('reports generator errors', async () => {
    const dir = await createTempProject({
      'src/bad.ts': 'export const x = 1 + 2\n',
    })

    await expect(
      rolldownBuild(
        { bad: path.join(dir, 'src/bad.ts') },
        [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
        { cwd: dir },
        {
          format: 'es',
          preserveModules: true,
          preserveModulesRoot: path.join(dir, 'src'),
        },
      ),
    ).rejects.toThrow()
  })

  test('emits transitive local dependencies when entry filters out non-entry chunks', async () => {
    const dir = await createTempProject({
      'src/util.ts': 'export const util: number = 1\n',
      'src/index.ts':
        "import { util } from './util'\nexport const result: number = util\n",
      'src/internal.ts': 'export const secret: number = 2\n',
    })

    const { chunks } = await rolldownBuild(
      {
        index: path.join(dir, 'src/index.ts'),
        internal: path.join(dir, 'src/internal.ts'),
      },
      [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
          entry: ['src/index.ts'],
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].js',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'index.d.ts',
      'index.js',
      'internal.js',
      'util.js',
    ])
    // Note: `index.d.ts` does not reference `util` because `result: number`
    // doesn't mention any symbol from `./util`. Now verify when `index.d.ts`
    // DOES reference a type from `./util`:
    const dir2 = await createTempProject({
      'src/util.ts':
        'export interface Util { v: number }\nexport const u: Util = { v: 1 }\n',
      'src/index.ts':
        "import { u, type Util } from './util'\nexport const result: Util = u\n",
      'src/internal.ts': 'export const secret: number = 2\n',
    })

    const { chunks: chunks2 } = await rolldownBuild(
      {
        index: path.join(dir2, 'src/index.ts'),
        internal: path.join(dir2, 'src/internal.ts'),
      },
      [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir2,
          entry: ['src/index.ts'],
        }),
      ],
      { cwd: dir2 },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir2, 'src'),
        entryFileNames: '[name].js',
      },
    )

    expect(chunks2.map((c) => c.fileName).toSorted()).toEqual([
      'index.d.ts',
      'index.js',
      'internal.js',
      'util.d.ts',
      'util.js',
    ])
  })

  test('emits handwritten adjacent .d.ts for JS chunks even when emitJs is false', async () => {
    const dir = await createTempProject({
      'src/legacy.js': 'export const x = 1\n',
      'src/legacy.d.ts': 'export declare const x: 1 /* legacy */\n',
      'src/index.ts': "export { x } from './legacy.js'\n",
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: false,
          emitJs: false,
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].mjs',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'index.d.mts',
      'index.mjs',
      'legacy.d.mts',
      'legacy.mjs',
    ])
    expect(byName.get('index.d.mts')).toContain('from "./legacy.mjs"')
    expect(byName.get('legacy.d.mts')).toContain('/* legacy */')
  })

  test('dtsOnly emits .d.ts entry inputs without doubling the .d extension', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const a: number = 1\n',
      'src/types.d.ts': 'export interface GlobalType { id: string }\n',
    })

    const { chunks } = await rolldownBuild(
      [path.join(dir, 'src/index.ts'), path.join(dir, 'src/types.d.ts')],
      [
        dts({
          bundle: false,
          dtsOnly: true,
          generator: 'oxc',
          tsconfig: false,
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].mjs',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'index.d.mts',
      'types.d.mts',
    ])
    expect(byName.get('types.d.mts')).toContain('export interface GlobalType')
  })

  test('emits valid declaration source maps with tsc generator', async () => {
    const dir = await createTempProject({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          declaration: true,
          declarationMap: true,
        },
      }),
      'src/index.ts': 'export const answer = 42\n',
    })
    const outDir = path.join(dir, 'dist')

    await build({
      input: { index: path.join(dir, 'src/index.ts') },
      cwd: dir,
      plugins: [
        dts({
          bundle: false,
          generator: 'tsc',
          tsc: { newContext: true },
          tsconfig: path.join(dir, 'tsconfig.json'),
          cwd: dir,
          sourcemap: true,
        }),
      ],
      output: {
        dir: outDir,
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].js',
      },
      write: true,
    })

    const dtsContent = await readFile(path.join(outDir, 'index.d.ts'), 'utf8')
    expect(dtsContent).toContain('//# sourceMappingURL=index.d.ts.map')

    const map = JSON.parse(
      await readFile(path.join(outDir, 'index.d.ts.map'), 'utf8'),
    )
    const consumer = new SourceMapConsumer(map)
    expect(consumer.version).toBe(3)
    expect(consumer.file).toBe('index.d.ts')
    expect(consumer.sources).toEqual(['../src/index.ts'])
    expect(consumer.sourcesContent).toBeUndefined()
  })

  test('resolves and rewrites tsconfig paths aliases', async () => {
    const dir = await createTempProject({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '@/*': ['src/*'],
          },
          isolatedDeclarations: true,
        },
      }),
      'src/shared/foo.ts': 'export interface Foo { id: string }\n',
      'src/index.ts':
        "import type { Foo } from '@/shared/foo'\nexport const item: Foo = { id: '1' }\n",
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [
        dts({
          bundle: false,
          generator: 'oxc',
          tsconfig: path.join(dir, 'tsconfig.json'),
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].mjs',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'index.d.mts',
      'index.mjs',
      'shared/foo.d.mts',
    ])
    expect(byName.get('index.d.mts')).toContain('from "./shared/foo.mjs"')
    expect(byName.get('shared/foo.d.mts')).toContain('export interface Foo')
  })

  test('maps custom language (Vue) sibling declarations with .vue.d.ts filename', async () => {
    const dir = await createTempProject({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          moduleResolution: 'bundler',
          target: 'ESNext',
          module: 'ESNext',
        },
      }),
      'src/Comp.vue':
        '<script setup lang="ts">\ndefineProps<{ title: string }>()\n</script>\n<template><div>{{ title }}</div></template>\n',
      'src/index.ts':
        "import type Comp from './Comp.vue'\nexport type MyComp = typeof Comp\n",
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [
        dts({
          bundle: false,
          generator: 'tsc',
          tsc: { vue: true, newContext: true },
          tsconfig: path.join(dir, 'tsconfig.json'),
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].js',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'Comp.vue.d.ts',
      'index.d.ts',
      'index.js',
    ])
    expect(byName.get('index.d.ts')).toContain("from './Comp.vue.js'")
  })

  test('warns when a referenced declaration escapes output directory without preserveModules', async () => {
    const dir = await createTempProject({
      'src/shared.ts': 'export interface Shared { v: number }\n',
      'src/nested/a.ts':
        "import type { Shared } from '../shared'\nexport const a: Shared = { v: 1 }\n",
    })

    const warnings: string[] = []
    await rolldownBuild(
      { a: path.join(dir, 'src/nested/a.ts') },
      [dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir })],
      {
        cwd: dir,
        onLog(level, log) {
          if (level === 'warn') warnings.push(log.message)
        },
      },
      {
        format: 'es',
        entryFileNames: '[name].js',
      },
    )

    expect(
      warnings.some((w) => w.includes('escapes the output directory')),
    ).toBe(true)
  })

  test('supports tsgo generator', async () => {
    const dir = await createTempProject({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          declaration: true,
          moduleResolution: 'bundler',
          module: 'ESNext',
          target: 'ESNext',
        },
      }),
      'src/dep.ts': 'export interface Dep { ok: boolean }\n',
      'src/index.ts':
        "import type { Dep } from './dep'\nexport const val: Dep = { ok: true }\n",
    })

    const { chunks } = await rolldownBuild(
      { index: path.join(dir, 'src/index.ts') },
      [
        dts({
          bundle: false,
          generator: 'tsgo',
          tsgo: { moduleUrl: tsgoModuleUrl },
          tsconfig: path.join(dir, 'tsconfig.json'),
          cwd: dir,
        }),
      ],
      { cwd: dir },
      {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: path.join(dir, 'src'),
        entryFileNames: '[name].mjs',
      },
    )

    const byName = new Map(
      chunks.map((c) => [c.fileName, c.type === 'chunk' ? c.code : c.source]),
    )
    expect([...byName.keys()].toSorted()).toEqual([
      'dep.d.mts',
      'index.d.mts',
      'index.mjs',
    ])
    expect(byName.get('index.d.mts')).toContain("from './dep.mjs'")
    expect(byName.get('dep.d.mts')).toContain('export interface Dep')
  })

  test('supports multi-output builds and aliased duplicate entries', async () => {
    const dir = await createTempProject({
      'src/index.ts': 'export const v: number = 1\n',
    })

    const bundle = await rolldown({
      input: {
        a: path.join(dir, 'src/index.ts'),
        b: path.join(dir, 'src/index.ts'),
      },
      cwd: dir,
      plugins: [
        dts({ bundle: false, generator: 'oxc', tsconfig: false, cwd: dir }),
      ],
    })
    try {
      const es = await bundle.generate({
        format: 'es',
        entryFileNames: '[name].mjs',
      })
      const cjs = await bundle.generate({
        format: 'cjs',
        entryFileNames: '[name].cjs',
      })
      expect(es.output.map((o) => o.fileName).toSorted()).toEqual([
        'a.d.mts',
        'a.mjs',
        'b.d.mts',
        'b.mjs',
      ])
      expect(cjs.output.map((o) => o.fileName).toSorted()).toEqual([
        'a.cjs',
        'a.d.cts',
        'b.cjs',
        'b.d.cts',
      ])
    } finally {
      await bundle.close()
    }
  })
})
