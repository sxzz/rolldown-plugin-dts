import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { dts, type Options } from '../src/index.ts'
import { fixture, rolldownBuild } from './utils.ts'

test('resolve dependencies', async () => {
  const { snapshot } = await rolldownBuild(
    fixture('resolve/resolve-dep.ts'),
    [
      dts({
        generator: 'oxc',
        dtsOnly: true,
      }),
    ],
    { external: ['rolldown'] },
  )
  expect(snapshot).contain('type TsconfigResult')
  expect(snapshot).not.contain('node_modules/rolldown')
})

test('resolve dts', async () => {
  const { snapshot } = await rolldownBuild(
    fixture('resolve/resolve-dts/index.ts'),
    [dts()],
  )
  expect(snapshot).matchSnapshot()
})

test('resolve dts keeps the package type of source files', async () => {
  const root = fixture('resolve/source-package-type')
  const loaded = Promise.withResolvers<void>()
  const { chunks } = await rolldownBuild(path.join(root, 'index.ts'), [
    dts({ cwd: root }),
    {
      name: 'declaration-first',
      load(id) {
        if (path.normalize(id) === path.join(root, 'a.ts')) loaded.resolve()
      },
      async transform(_code, id) {
        if (path.normalize(id) === path.join(root, 'b.ts')) await loaded.promise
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

describe('resolve paths', () => {
  test.each(['oxc', 'tsc'] as const)('resolver: %s', async (resolver) => {
    const root = fixture('resolve/paths')
    const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
      dts({
        generator: 'oxc',
        dtsOnly: true,
        tsconfig: path.resolve(root, 'tsconfig.json'),
        resolver,
      }),
    ])
    expect(snapshot).toMatchSnapshot()
  })
})

test.each<[string, Options]>([
  ['tsc', { generator: 'tsc', tsc: { newContext: true } }],
  ['tsc build', { generator: 'tsc', tsc: { build: true } }],
  [
    'tsgo',
    {
      generator: 'tsgo',
      tsgo: { moduleUrl: import.meta.resolve('typescript-next') },
    },
  ],
])('%s: tsconfig in a symlinked directory', async (_, options) => {
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), 'rolldown-plugin-dts-')),
  )
  try {
    const project = path.join(dir, 'project')
    const alias = path.join(dir, 'alias')
    await mkdir(project)
    await writeFile(
      path.join(project, 'index.ts'),
      'export const value: number = 1',
    )
    // `files` must still resolve from `project`, not from the link target.
    await writeFile(
      path.join(dir, 'shared.json'),
      JSON.stringify({ files: ['index.ts'] }),
    )
    await symlink(
      path.join(dir, 'shared.json'),
      path.join(project, 'tsconfig.json'),
    )
    await symlink(project, alias, 'junction')

    const { snapshot } = await rolldownBuild(path.join(project, 'index.ts'), [
      dts({
        ...options,
        tsconfig: path.join(alias, 'tsconfig.json'),
        dtsOnly: true,
      }),
    ])
    expect(snapshot).toContain('value: number')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('keeps untyped JS dependencies external with emitJs', async () => {
  const root = fixture('resolve/emit-js-untyped-dep')

  const { chunks } = await rolldownBuild(
    [path.join(root, 'index.ts')],
    [dts({ emitJs: true, tsconfig: false, dtsOnly: true })],
    { cwd: root },
  )
  expect(chunks[0].code).toContain('from "untyped-dep"')
})

test('should error when file import cannot be found', async () => {
  await expect(() =>
    rolldownBuild(fixture('resolve/unresolved-import/ts.ts'), [
      dts({
        dtsOnly: true,
      }),
    ]),
  ).rejects.toThrow("Could not resolve './missing-file'")
})

// https://github.com/sxzz/rolldown-plugin-dts/issues/136
test('css.ts files', async () => {
  const root = fixture('resolve/css-ts')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
})

// https://github.com/rolldown/tsdown/issues/170
test('real css imports are externalized', async () => {
  const root = fixture('resolve/css-real')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
  expect(snapshot).not.toContain('.main')
})

test('scss imports are externalized', async () => {
  const root = fixture('resolve/css-scss')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
  expect(snapshot).not.toContain('.main')
})
