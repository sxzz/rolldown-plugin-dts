import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { dts } from '../src/index.ts'
import { fixture, rolldownBuild } from './utils.ts'

const dirname = path.dirname(fileURLToPath(import.meta.url))

test('dtsOnly accepts source and declaration entries together', async () => {
  const { chunks } = await rolldownBuild(
    [fixture('common/basic.ts'), fixture('dts-input/dts-input.d.ts')],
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
      [fixture('common/basic.ts'), fixture('dts-input/dts-input.d.ts')],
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
    fixture('common/basic.ts'),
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
