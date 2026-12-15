import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { dts } from '../src/index.ts'
import { fixture, rolldownBuild } from './utils.ts'

const dirname = path.dirname(fileURLToPath(import.meta.url))

test('dtsOnly accepts source and declaration entries together', async () => {
  const { chunks } = await rolldownBuild(
    [
      fixture('fake-js/declarations/basic.ts'),
      fixture('dts-only/dts-input.d.ts'),
    ],
    [dts({ dtsOnly: true })],
  )
  expect(chunks.map((chunk) => chunk.fileName).toSorted()).toEqual([
    'basic.d.ts',
    'dts-input.d.ts',
  ])
})

test.each<[string, RegExp, RegExp]>([
  ['[name].d.ts', /^basic\.d\.ts$/, /^dts-input\.d\.ts$/],
  ['[name].d.mts', /^basic\.d\.mts$/, /^dts-input\.d\.mts$/],
  ['[name].ts', /^basic\.d\.ts$/, /^dts-input\.d\.ts$/],
  ['[name].mjs', /^basic\.d\.mts$/, /^dts-input\.d\.mts$/],
  [
    'types/[name]-[hash].d.ts',
    /^types\/basic-[\w-]+\.d\.ts$/,
    /^types\/dts-input-[\w-]+\.d\.ts$/,
  ],
])(
  'dtsOnly with entryFileNames %s does not duplicate `.d`',
  async (entryFileNames, sourceFile, declarationFile) => {
    const { chunks } = await rolldownBuild(
      [
        fixture('fake-js/declarations/basic.ts'),
        fixture('dts-only/dts-input.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames },
    )
    const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(fileNames).toHaveLength(2)
    expect(fileNames[0]).toMatch(sourceFile)
    expect(fileNames[1]).toMatch(declarationFile)
  },
)

test('dtsOnly keeps code added by later transforms out of declarations', async () => {
  const { snapshot } = await rolldownBuild(
    fixture('fake-js/declarations/basic.ts'),
    [
      {
        name: 'inject-import',
        transform(code, id) {
          if (!id.endsWith('basic.ts')) return
          return `import { ref } from 'vue'\nref()\n${code}`
        },
      },
      dts({ dtsOnly: true }),
    ],
    { external: ['vue'] },
  )
  expect(snapshot).not.toContain('vue')
  expect(snapshot).toContain('export declare const foo: number')
})

test.each([undefined, true, {}])(
  'dtsOnly drops unused external imports (treeshake: %o)',
  async (treeshake) => {
    const { snapshot } = await rolldownBuild(
      fixture('dts-only/unused-external/index.d.ts'),
      [dts({ dtsOnly: true })],
      { platform: 'node', treeshake },
    )
    expect(snapshot).not.toContain('node:http')
    expect(snapshot).toContain('type A = string')
  },
)

test('dtsOnly keeps global augmentations of side-effect imports', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'rollup-plugin-dts/extend-global-module/index.d.ts'),
    [dts({ dtsOnly: true, tsconfig: false })],
    { treeshake: undefined },
  )
  expect(snapshot).toContain('second2: Second')
  expect(snapshot).toContain('declare module "foobar"')
})

describe('dts input', () => {
  test('input array', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [fixture('dts-only/dts-input.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(chunks[0].fileName).toBe('dts-input.d.ts')
    expect(snapshot).toMatchSnapshot()
  })

  test('input object', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      { index: fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
    expect(snapshot).toMatchSnapshot()
  })

  test('.d in chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d': fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
  })

  test('full extension in chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d.mts': fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.mts')
  })

  test('custom entryFileNames with .d', async () => {
    const { chunks } = await rolldownBuild(
      { index: fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: '[name].d.cts',
      },
    )
    expect(chunks[0].fileName).toBe('index.d.cts')
  })

  test('custom entryFileNames without .d', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('dts-only/dts-input.d.ts')],
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].mts' },
    )
    expect(chunks[0].fileName).toBe('dts-input.d.mts')
  })

  test('custom entryFileNames function', async () => {
    const { chunks } = await rolldownBuild(
      { index: fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: () => '[name].mts',
      },
    )
    expect(chunks[0].fileName).toBe('index.d.mts')
  })

  test('invalid entryFileNames gets overridden with stripped .d', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d': fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].invalid' },
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
  })

  test('invalid entryFileNames gets overridden and preserves subextension', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.asdf': fixture('dts-only/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].invalid' },
    )
    expect(chunks[0].fileName).toBe('index.asdf.d.ts')
  })

  test('default chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        fixture('dts-only/multi-input/input1.d.ts'),
        fixture('dts-only/multi-input/input2.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: '[name].mts',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toMatchInlineSnapshot(`
      [
        "input1.d.mts",
        "input2.d.mts",
        "types-RNYvPRwl.d.ts",
      ]
    `)

    expect(snapshot).toMatchSnapshot()
  })

  test('custom chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        fixture('dts-only/multi-input/input1.d.ts'),
        fixture('dts-only/multi-input/input2.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        chunkFileNames: 'chunks/[hash]-[name].ts',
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
})

describe('entryFileNames', () => {
  test('default chunk name', async () => {
    const { chunks, snapshot } = await rolldownBuild(
      [
        fixture('generate/output/alias/input1.ts'),
        fixture('generate/output/alias/input2.ts'),
      ],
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
        fixture('dts-only/multi-input/input1.d.ts'),
        fixture('dts-only/multi-input/input2.d.ts'),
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
        cache: fixture('dts-only/out-extension/cache.ts'),
        event: fixture('dts-only/out-extension/event.ts'),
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
        cache: fixture('dts-only/out-extension/cache.ts'),
        event: fixture('dts-only/out-extension/event.ts'),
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
    fixture('dts-only/manual-chunk/entry.ts'),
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
    fixture('dts-only/manual-chunk/entry.ts'),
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
