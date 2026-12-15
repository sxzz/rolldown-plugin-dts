import { describe, expect, test } from 'vitest'
import { dts } from '../src/index.ts'
import { fixture, rolldownBuild } from './utils.ts'

// Test alias mapping based on rolldown input option
test('input alias', async () => {
  const root = fixture('output/alias')
  const { snapshot, chunks } = await rolldownBuild(
    // A mapping from output chunk names to input files. This mapping should
    // be used in both JS and DTS outputs.
    {
      output1: 'input1.ts',
      'output2/index': 'input2.ts',
    },
    [dts()],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  // The JS output and DTS output should have the same structure
  expect(fileNames).toContain('output1.d.ts')
  expect(fileNames).toContain('output1.js')
  expect(fileNames).toContain('output2/index.d.ts')
  expect(fileNames).toContain('output2/index.js')

  expect(snapshot).toMatchSnapshot()
})

test('entry option - include glob', async () => {
  const root = fixture('output/alias')
  const { chunks } = await rolldownBuild(
    {
      output1: 'input1.ts',
      'output2/index': 'input2.ts',
    },
    [dts({ entry: 'input1.ts', cwd: root })],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  expect(fileNames).toContain('output1.d.ts')
  expect(fileNames).toContain('output1.js')
  expect(fileNames).toContain('output2/index.js')
  expect(fileNames).not.toContain('output2/index.d.ts')
})

test('entry option - negation glob', async () => {
  const root = fixture('output/alias')
  const { chunks } = await rolldownBuild(
    {
      output1: 'input1.ts',
      'output2/index': 'input2.ts',
    },
    [
      dts({
        entry: ['**/*.ts', '!input2.ts'],
        cwd: root,
      }),
    ],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  expect(fileNames).toContain('output1.d.ts')
  expect(fileNames).toContain('output1.js')
  expect(fileNames).toContain('output2/index.js')
  expect(fileNames).not.toContain('output2/index.d.ts')
})

test('entry option - does not add non-entry files', async () => {
  const root = fixture('output/alias')
  const { chunks } = await rolldownBuild(
    { output1: 'input1.ts' },
    [dts({ entry: '**/*.ts', cwd: root })],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  // `input2.ts` and `shared.ts` match, but are only imported by the entry.
  expect(fileNames).toEqual(['output1.d.ts', 'output1.js'])
})

describe('entryFileNames', () => {
  test('.mjs -> .d.mts', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('common/basic.ts')],
      [dts()],
      {},
      {
        entryFileNames: '[name].mjs',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['basic.d.mts', 'basic.mjs'])
  })

  test('.cjs -> .d.cts', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('common/basic.ts')],
      [dts()],
      {},
      {
        entryFileNames: '[name].cjs',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['basic.cjs', 'basic.d.cts'])
  })

  test('.mjs -> .d.mts with custom chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { custom: fixture('common/basic.ts') },
      [dts()],
      {},
      { entryFileNames: '[name].mjs' },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['custom.d.mts', 'custom.mjs'])
  })

  test('preserves invalid extension', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('common/basic.ts')],
      [dts()],
      {},
      {
        entryFileNames: '[name].invalid',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['basic.d.invalid', 'basic.invalid'])
  })

  test('same-name output (for JS & DTS)', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('output/same-name/index.ts')],
      [dts()],
      {},
      {
        preserveModules: true,
        entryFileNames: 'foo.d.ts',
      },
    )

    expect(chunks.every((chunk) => chunk.fileName.endsWith('.d.ts'))).toBe(true)
  })

  test('default chunk name', async () => {
    const { chunks, snapshot } = await rolldownBuild(
      [fixture('output/alias/input1.ts'), fixture('output/alias/input2.ts')],
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: '[name].mjs',
        chunkFileNames: 'chunks/[hash].js',
      },
    )
    expect(snapshot).toMatchSnapshot()

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames.toSorted()).toEqual([
      expect.stringMatching(/^chunks\/.+\.d\.ts$/),
      'input1.d.mts',
      'input2.d.mts',
    ])
  })

  test('custom chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        fixture('dts-input/multi-input/input1.d.ts'),
        fixture('dts-input/multi-input/input2.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        chunkFileNames: 'chunks/[hash]-[name].js',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toMatchInlineSnapshot(`
      [
        "chunks/RNYvPRwl-types.d.ts",
        "input1.d.ts",
        "input2.d.ts",
      ]
    `)

    expect(snapshot).toMatchSnapshot()
  })

  test('respects dts extension from a naming function in unbundled dts-only builds', async () => {
    const { chunks } = await rolldownBuild(
      {
        cache: fixture('output/dts-only-out-extension/cache.ts'),
        event: fixture('output/dts-only-out-extension/event.ts'),
      },
      [dts({ dtsOnly: true })],
      {},
      {
        preserveModules: true,
        entryFileNames: (chunk) =>
          `[name]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`,
        chunkFileNames: (chunk) =>
          `[name]-[hash]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`,
      },
    )

    expect(chunks.map((chunk) => chunk.fileName).toSorted()).toStrictEqual([
      'cache.d.ts',
      'error-shape.d.ts',
      'event.d.ts',
    ])

    for (const fileName of ['cache.d.ts', 'event.d.ts']) {
      const chunk = chunks.find((chunk) => chunk.fileName === fileName)
      expect(chunk?.type).toBe('chunk')
      if (chunk?.type === 'chunk') {
        expect(chunk.code).toContain('from "./error-shape.js"')
      }
    }
  })

  test('passes `.d` chunk names to naming functions in dts-only builds', async () => {
    const names: string[] = []
    const { chunks } = await rolldownBuild(
      {
        cache: fixture('output/dts-only-out-extension/cache.ts'),
        event: fixture('output/dts-only-out-extension/event.ts'),
      },
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: (chunk) => {
          names.push(chunk.name)
          return `[name]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`
        },
        chunkFileNames: (chunk) => {
          names.push(chunk.name)
          return `[name]-[hash]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`
        },
      },
    )

    expect(names.length).toBeGreaterThan(0)
    expect(names.every((name) => name.endsWith('.d'))).toBe(true)

    const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(fileNames).toHaveLength(3)
    expect(fileNames[0]).toBe('cache.d.ts')
    expect(fileNames[1]).toMatch(/^error-shape-[\w-]+\.d\.ts$/)
    expect(fileNames[2]).toBe('event.d.ts')
  })
})

test('manualChunks', async () => {
  const { snapshot, chunks } = await rolldownBuild(
    fixture('output/manual-chunk/entry.ts'),
    [dts({ dtsOnly: true })],
    {},
    {
      manualChunks(id) {
        if (id.includes('shared1')) return 'shared1-chunk.d'
      },
    },
  )
  expect(snapshot).toMatchSnapshot()
  expect(chunks).toHaveLength(2)
})

test('codeSplitting', async () => {
  const { snapshot, chunks } = await rolldownBuild(
    fixture('output/manual-chunk/entry.ts'),
    [dts({ dtsOnly: true })],
    {},
    {
      codeSplitting: {
        groups: [{ test: /shared1/, name: 'shared1-chunk.d' }],
      },
    },
  )
  expect(snapshot).toMatchSnapshot()
  expect(chunks).toHaveLength(2)
})
