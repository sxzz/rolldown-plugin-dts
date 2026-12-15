import { mkdir, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { fixture, getTsgoPath, rolldownBuild } from '../utils.ts'

const root = fixture('generator/tsgo/vfs')
const moduleUrl = import.meta.resolve('typescript-next')
const tsconfig = path.join(root, 'tsconfig.json')
const a = path.join(root, 'a.ts')
const b = path.join(root, 'b.ts')

test('tsgo with custom path', async () => {
  const tsserverPath = getTsgoPath()
  const { snapshot } = await rolldownBuild(
    fixture('fake-js/declarations/basic.ts'),
    [
      dts({
        generator: 'tsgo',
        tsgo: { moduleUrl, path: tsserverPath },
        tsconfig: fixture('fake-js/declarations/basic.tsconfig.json'),
      }),
    ],
  )
  expect(snapshot).toMatchSnapshot()
})

test('tsgo vfs uses transformed source code', async () => {
  const input = fixture('fake-js/declarations/basic.ts')
  const basicTsconfig = fixture('fake-js/declarations/basic.tsconfig.json')
  const transform = {
    name: 'transform-before-dts',
    transform: {
      order: 'pre' as const,
      handler(code: string, id: string) {
        if (id !== input) return
        return code.replace(
          'export const foo: number = 42',
          "export const foo: 'transformed' = 'transformed'",
        )
      },
    },
  }

  const disk = await rolldownBuild(input, [
    transform,
    dts({
      generator: 'tsgo',
      tsgo: { moduleUrl },
      tsconfig: basicTsconfig,
      dtsOnly: true,
    }),
  ])
  const virtual = await rolldownBuild(input, [
    transform,
    dts({
      generator: 'tsgo',
      tsconfig: basicTsconfig,
      dtsOnly: true,
      tsgo: { moduleUrl, vfs: true },
    }),
  ])

  expect(disk.snapshot).toContain('foo: number')
  expect(disk.snapshot).not.toContain("foo: 'transformed'")
  expect(virtual.snapshot).toContain("foo: 'transformed'")
})

test('tsgo vfs infers from transformed dependencies in dtsOnly builds', async () => {
  const fixtureDir = fixture('generator/tsgo/vfs-dependency')
  const dep = path.join(fixtureDir, 'dep.ts')
  const { snapshot } = await rolldownBuild(path.join(fixtureDir, 'main.ts'), [
    {
      name: 'transform-dependency',
      transform: {
        order: 'pre',
        handler(code, id) {
          if (id !== dep) return
          return code.replace(
            'foo: number = 1',
            "foo: 'transformed' = 'transformed'",
          )
        },
      },
    },
    dts({
      generator: 'tsgo',
      tsconfig: path.join(fixtureDir, 'tsconfig.json'),
      dtsOnly: true,
      tsgo: { moduleUrl, vfs: true },
    }),
  ])
  // `main.d.ts` does not import `dep`, so only preloading the transformed
  // dependency gets this type right.
  expect(snapshot).toContain('declare const bar: "transformed"')
})

test('tsgo vfs keeps the package type of preloaded sources', async () => {
  const fixtureDir = fixture('resolver/source-package-type')
  const loaded = Promise.withResolvers<void>()
  const { chunks } = await rolldownBuild(path.join(fixtureDir, 'index.ts'), [
    dts({
      generator: 'tsgo',
      tsconfig: path.join(fixtureDir, 'tsconfig.json'),
      tsgo: { moduleUrl, vfs: true },
    }),
    {
      name: 'preload-first',
      load(id) {
        if (path.normalize(id) === path.join(fixtureDir, 'a.ts'))
          loaded.resolve()
      },
      async transform(_code, id) {
        if (path.normalize(id) === path.join(fixtureDir, 'b.ts'))
          await loaded.promise
      },
    },
  ])
  const js = chunks.find(
    (chunk) => chunk.type === 'chunk' && chunk.fileName === 'index.js',
  )
  if (!js || js.type !== 'chunk') throw new Error('Missing index.js output')
  const url = `data:text/javascript,${encodeURIComponent(js.code)}`
  const { value } = await import(/* @vite-ignore */ url)
  expect(value).toEqual({ __esModule: true, default: 'default-field' })
})

test('emits package sources through referenced projects', async () => {
  const fixtureDir = fixture('generator/tsgo/project-references')
  await Promise.all(
    [
      { consumer: 'app', name: 'model', target: 'lib' },
      { consumer: 'lib', name: 'base', target: 'base' },
    ].map(async ({ consumer, name, target }) => {
      const directory = path.join(fixtureDir, consumer, 'node_modules/@fixture')
      const link = path.join(directory, name)
      await mkdir(directory, { recursive: true })
      await rm(link, { force: true, recursive: true })
      await symlink(path.join(fixtureDir, target), link, 'junction')
    }),
  )
  const { snapshot } = await rolldownBuild(
    path.join(fixtureDir, 'app/src/index.ts'),
    [
      dts({
        generator: 'tsgo',
        tsconfig: path.join(fixtureDir, 'app/tsconfig.json'),
        tsgo: { moduleUrl },
      }),
    ],
  )

  expect(snapshot).toContain('readonly value: string')
})

test.each([false, true])(
  'tsgo vfs infers types from transformed dependencies (circular: %s)',
  async (circular) => {
    const { chunks } = await rolldownBuild(a, [
      {
        name: 'transform-dependency-before-dts',
        transform: {
          order: 'pre',
          handler(_code, id) {
            if (id !== b) return
            return `
            ${circular ? "import { pair } from './a.ts'; export function getPair() { return pair }" : ''}
            export const valueB: string = 'transformed'
          `
          },
        },
      },
      dts({
        generator: 'tsgo',
        tsconfig,
        tsgo: { moduleUrl, vfs: true },
      }),
    ])

    const declaration = chunks
      .filter((chunk) => chunk.type === 'chunk')
      .find((chunk) => chunk.fileName === 'a.d.ts')
    expect(declaration).toBeDefined()
    expect(declaration!.code).toContain('valueB: string')
    expect(declaration!.code).not.toContain('valueB: number')
  },
)
