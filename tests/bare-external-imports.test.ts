import { SourceMapConsumer, type SourceMapInput } from '@jridgewell/source-map'
import { rolldownBuild } from '@sxzz/test-utils'
import { expect, test } from 'vitest'
import { dts, type Options } from '../src/index.ts'
import { findSourceMapChunk, fixture } from './utils.ts'
import type { OutputOptions, Plugin, RolldownOutput } from 'rolldown'

function build(
  entries: string[] = [],
  options: Options = {},
  output: OutputOptions = {},
  plugins: Plugin[] = [],
) {
  return rolldownBuild(
    ['index.ts', ...entries],
    [
      ...plugins,
      dts({ generator: 'oxc', tsconfig: false, ...options }),
      {
        name: 'external-declarations',
        resolveId(id) {
          if (['effects', 'empty-import', 'empty-export'].includes(id)) {
            return { id, external: true }
          }
        },
      },
    ],
    {
      cwd: fixture('bare-external-imports'),
      external: ['picomatch', 'ambient-pkg'],
      treeshake: true,
    },
    { entryFileNames: '[name].mjs', chunkFileNames: '[name].js', ...output },
  )
}

function getChunk(chunks: RolldownOutput['output'], fileName: string) {
  const chunk = chunks.find((chunk) => chunk.fileName === fileName)
  if (chunk?.type !== 'chunk') throw new Error(`Missing chunk ${fileName}`)
  return chunk
}

test('drops a generated bare external import only from the declaration chunk', async () => {
  const { chunks } = await build()

  expect(getChunk(chunks, 'index.d.mts').code).toBe(
    'export declare const hi = 1;',
  )
  expect(getChunk(chunks, 'index.mjs').code).toContain('import "picomatch"')
})

test('keeps authored bare imports and empty import and export lists', async () => {
  const { chunks } = await build(['explicit.d.ts'])

  expect(getChunk(chunks, 'explicit.d.mts').code).toContain(
    'import "effects";\nimport "empty-import";\nimport "empty-export";',
  )
  expect(getChunk(chunks, 'index.d.mts').code).not.toContain('picomatch')
})

test('keeps an external in the shared declaration chunk when an entry imports it bare', async () => {
  const { chunks } = await build(['first.d.ts', 'second.d.ts'])

  const shared = getChunk(chunks, 'shared.d.ts')
  expect(shared.code).toContain('import "effects"')
  expect(shared.code).not.toContain('picomatch')
  expect(shared.code).toContain('interface Shared')
  expect(
    chunks.filter(
      (chunk) =>
        chunk.type === 'chunk' && chunk.imports.includes('shared.d.ts'),
    ),
  ).toHaveLength(2)
})

test('keeps a resolved bare alias with an output.paths object', async () => {
  const paths = { effects: 'cdn-effects', picomatch: 'effects' }
  let resolved = false
  const { chunks } = await build(['aliased.d.ts'], {}, { paths }, [
    {
      name: 'alias-effects',
      resolveId(id) {
        if (id !== 'effects-alias') return
        const externalId = resolved ? 'other-effects' : 'effects'
        resolved = true
        return { id: externalId, external: true }
      },
    },
  ])

  expect(getChunk(chunks, 'aliased.d.mts').code).toContain(
    'import "cdn-effects"',
  )
  expect(getChunk(chunks, 'index.d.mts').code).not.toContain('import "effects"')
  expect(getChunk(chunks, 'index.mjs').code).toContain('import "effects"')
})

test('preserves the banner next to a dropped bare import', async () => {
  const { chunks } = await build([], {}, { banner: '/*! License 😀 */' })

  expect(getChunk(chunks, 'index.d.mts').code).toBe(
    '/*! License 😀 */\nexport declare const hi = 1;',
  )
})

test('keeps a banner import next to a named import from the same package', async () => {
  const { chunks } = await build(
    ['named.d.ts'],
    {},
    {
      banner: (chunk) =>
        chunk.fileName === 'named.d.mts' ? 'import "ambient-pkg";' : '',
    },
  )

  const { code } = getChunk(chunks, 'named.d.mts')
  expect(code).toContain('import { T } from "ambient-pkg";')
  expect(code).toContain('import "ambient-pkg";')
})

test('maps a declaration after a dropped import to its original position', async () => {
  const compilerOptions = { declarationMap: true }
  const filtered = await build([], { compilerOptions })
  const unfiltered = await build([], { compilerOptions, sideEffects: true })

  function position({ chunks }: typeof filtered) {
    const chunk = getChunk(chunks, 'index.d.mts')
    const lines = chunk.code.split('\n')
    const line = lines.findIndex((line) => line.includes('const hi'))
    const consumer = new SourceMapConsumer(
      findSourceMapChunk(chunks, 'index.d.mts.map') as SourceMapInput,
    )
    return {
      line: line + 1,
      original: consumer.originalPositionFor({
        line: line + 1,
        column: lines[line].indexOf('hi'),
      }),
    }
  }

  const before = position(unfiltered)
  const after = position(filtered)
  expect(before.original).toMatchObject({ line: 7, column: 13 })
  expect(after.original).toEqual(before.original)
  expect(after.line).toBe(before.line - 1)
})

test('keeps generated bare imports with import attributes', async () => {
  const { chunks } = await rolldownBuild(
    ['attributes.ts'],
    [dts({ generator: 'oxc', tsconfig: false })],
    {
      cwd: fixture('bare-external-imports'),
      external: ['picomatch', 'attributed-pkg'],
      experimental: { importAttributes: true },
      treeshake: true,
    },
    { entryFileNames: '[name].mjs' },
  )

  expect(getChunk(chunks, 'attributes.d.mts').code).toContain(
    'import "attributed-pkg" with { mode: "test" };',
  )
})

test('keeps generated bare imports in .d.cts entries in an ES build', async () => {
  const { chunks } = await build(
    [],
    {},
    {
      entryFileNames: ({ name }) =>
        name.endsWith('.d') ? '[name].cjs' : '[name].mjs',
    },
  )

  expect(getChunk(chunks, 'index.d.cts').code).toBe(
    'import "picomatch";\nexport declare const hi = 1;',
  )
})
