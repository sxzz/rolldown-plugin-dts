import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { SourceMapConsumer } from '@jridgewell/source-map'
import { expectFilesSnapshot } from '@sxzz/test-utils'
import { describe, expect, test } from 'vitest'
import { dts, type Options } from '../../src/index.ts'
import { build, buildDts, fixture, getTestDir, takeWarnings } from '../utils.ts'

const input = fixture('generate/source-map/basic/index.ts')
const tsconfig = fixture('generate/source-map/basic/tsconfig.json')
const tsgoModuleUrl = import.meta.resolve('typescript-next')

/**
 * Writes the declarations with source maps into the test directory.
 */
async function writeDts(input: string, options: Options): Promise<string> {
  const dir = getTestDir()
  await build({
    input,
    plugins: [dts({ ...options, sourcemap: true, dtsOnly: true })],
    output: { dir },
    write: true,
  })
  return dir
}

function validateSourceMap(sourcemap: string) {
  const map = JSON.parse(sourcemap)
  const consumer = new SourceMapConsumer(map)
  expect(consumer.version).toBe(3)
  expect(consumer.names).toEqual([])
  expect(consumer.file).toBe('index.d.ts')
  expect(consumer.sourcesContent).toBeUndefined()
  expect(consumer.sources).toEqual([
    '../../fixtures/generate/source-map/basic/mod.ts',
    '../../fixtures/generate/source-map/basic/index.ts',
  ])
  const mappings: any[] = []
  consumer.eachMapping((mapping) => {
    mappings.push(mapping)
  })
  expect(mappings.length).toBeGreaterThan(0)
}

test('oxc', async () => {
  const dir = await writeDts(input, {
    generator: 'oxc',
    tsconfig,
  })
  await expectFilesSnapshot(dir, '__snapshots__/source-map-oxc.md')
  const sourcemap = await readFile(path.resolve(dir, 'index.d.ts.map'), 'utf8')
  validateSourceMap(sourcemap)
})

test.each([true, false])(
  'tsc with tsconfig declaration=%s',
  async (declaration) => {
    const dir = await writeDts(input, {
      generator: 'tsc',
      tsc: { newContext: true },
      tsconfig,
      compilerOptions: { declaration },
    })
    await expectFilesSnapshot(dir, '__snapshots__/source-map-tsc.md')
    const sourcemap = await readFile(
      path.resolve(dir, 'index.d.ts.map'),
      'utf8',
    )
    validateSourceMap(sourcemap)
  },
)

test('tsgo', async () => {
  const dir = await writeDts(input, {
    generator: 'tsgo',
    tsgo: { moduleUrl: tsgoModuleUrl },
    tsconfig,
  })
  await expectFilesSnapshot(dir, '__snapshots__/source-map-tsgo.md')
  const sourcemap = await readFile(path.resolve(dir, 'index.d.ts.map'), 'utf8')
  validateSourceMap(sourcemap)
})

test.each([true, false])(
  'tsgo sourcemap with tsconfig declarationMap=%s',
  async (declarationMap) => {
    const dir = await writeDts(input, {
      generator: 'tsgo',
      tsgo: { moduleUrl: tsgoModuleUrl },
      tsconfig: declarationMap
        ? tsconfig
        : fixture('generate/source-map/basic/tsconfig-no-declaration-map.json'),
    })

    if (declarationMap) {
      const sourcemap = await readFile(
        path.resolve(dir, 'index.d.ts.map'),
        'utf8',
      )
      validateSourceMap(sourcemap)
    } else {
      expect(takeWarnings()).toEqual([
        "The `tsgo` generator requires `compilerOptions.declarationMap: true` in your tsconfig file for source mappings. The plugin's `sourcemap` option does not override the tsconfig.",
      ])
    }
  },
)

// https://github.com/rolldown/tsdown/issues/426
describe('default export binding', () => {
  const root = fixture('generate/source-map/default-export')
  const generators = {
    tsc: { generator: 'tsc', tsc: { newContext: true } },
    tsgo: { generator: 'tsgo', tsgo: { moduleUrl: tsgoModuleUrl } },
    oxc: { generator: 'oxc' },
  } as const

  test.each([
    // no mapping of its own, falls back to the `export default` statement
    ['expression', 'tsc', [3, 0]],
    ['expression', 'tsgo', [3, 0]],
    ['member-expression', 'tsc', [3, 0]],
    ['member-expression', 'tsgo', [3, 0]],
    ['non-ascii', 'tsc', [3, 0]],
    ['non-ascii', 'tsgo', [3, 0]],
    ['export-assignment', 'tsc', [3, 0]],
    ['export-assignment', 'tsgo', [3, 0]],
    ['object', 'tsc', [3, 0]],
    ['object', 'tsgo', [3, 0]],
    // oxc maps the declaration itself
    ['object', 'oxc', [3, 0]],
    // the line has mappings already, the binding is left alone
    ['typed', 'tsc', [6, 20]],
    ['typed', 'tsgo', [6, 20]],
    ['typed', 'oxc', [6, 0]],
    // user declarations keep their position
    ['user-binding', 'tsc', [1, 6]],
    ['user-binding', 'tsgo', [1, 6]],
    ['user-binding', 'oxc', [1, 6]],
    ['user-class', 'tsc', [1, 6]],
    ['user-class', 'tsgo', [1, 6]],
    ['user-class', 'oxc', [1, 6]],
    ['user-overload', 'tsc', [1, 9]],
    ['user-overload', 'tsgo', [1, 9]],
    ['user-overload', 'oxc', [1, 9]],
    ['user-non-ascii', 'tsc', [2, 6]],
    ['user-non-ascii', 'tsgo', [2, 6]],
    ['user-non-ascii', 'oxc', [2, 6]],
  ] as const)('%s (%s)', async (fixture, generator, [line, column]) => {
    const dir = await writeDts(path.resolve(root, `${fixture}.ts`), {
      ...generators[generator],
      tsconfig: path.resolve(root, 'tsconfig.json'),
    })

    if (fixture === 'export-assignment') {
      expect(takeWarnings()).toEqual([
        expect.stringContaining(`${fixture}.d.ts uses CommonJS dts syntax`),
      ])
    }

    const fileName = path.resolve(dir, `${fixture}.d.ts`)
    const lines = (await readFile(fileName, 'utf8')).split('\n')
    const generatedLine = lines.findIndex((code) => code.includes('_default'))
    const generatedColumn = lines[generatedLine].indexOf('_default')

    const consumer = new SourceMapConsumer(
      JSON.parse(await readFile(`${fileName}.map`, 'utf8')),
    )
    const mappings: any[] = []
    consumer.eachMapping((mapping) => {
      mappings.push(mapping)
    })
    expect(
      mappings.find(
        (mapping) =>
          mapping.generatedLine === generatedLine + 1 &&
          mapping.generatedColumn === generatedColumn,
      ),
    ).toMatchObject({ originalLine: line, originalColumn: column })
  })
})

// https://github.com/rolldown/tsdown/issues/975
test('empty dts chunk does not break output sourcemap', async () => {
  await buildDts(
    fixture('generate/source-map/empty-chunk/index.ts'),
    {},
    {},
    { sourcemap: true, preserveModules: true },
  )
  // e.g. `SOURCEMAP_BROKEN`
  expect(takeWarnings()).toEqual([])
})

test('disable dts source map only', async () => {
  const { chunks } = await buildDts(
    input,
    { sourcemap: false },
    {},
    { sourcemap: true },
  )
  expect(chunks.map((chunk) => chunk.fileName).toSorted()).toEqual([
    'index.d.ts',
    'index.js',
    'index.js.map',
    expect.stringContaining('rolldown-runtime-'),
  ])
})

// https://github.com/rolldown/tsdown/issues/1091
test.each([true, 'inline'] as const)(
  'disable dts source map only does not leave sourceMappingURL (sourcemap: %s)',
  async (sourcemap) => {
    const { chunks } = await buildDts(
      input,
      { sourcemap: false },
      {},
      { sourcemap },
    )

    const dtsChunk = chunks.find((chunk) => chunk.fileName === 'index.d.ts')
    expect(dtsChunk?.type).toBe('chunk')
    if (dtsChunk?.type !== 'chunk') return
    expect(dtsChunk.code).not.toContain('sourceMappingURL')
    expect(dtsChunk.map).toBeNull()

    const jsChunk = chunks.find((chunk) => chunk.fileName === 'index.js')
    if (jsChunk?.type !== 'chunk') throw new Error('missing index.js')
    expect(jsChunk.code).toContain('//# sourceMappingURL=')
  },
)
