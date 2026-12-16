import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeEach, describe, expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import {
  buildDts,
  copyFixture,
  findSourceMapChunk,
  fixture,
  rolldownBuild,
} from '../utils.ts'

const fixtureDir = fixture('custom-language/content-mapper/basic')
let root: string
beforeEach(async () => {
  root = await copyFixture(fixtureDir)
  await mkdir(path.join(root, 'node_modules'))
  await symlink(
    path.join(root, 'mapper'),
    path.join(root, 'node_modules/test-content-mapper'),
    'dir',
  )
})
describe.each([
  ['tsgo', import.meta.resolve('typescript-next')],
  ['tsrs', import.meta.resolve('tsrs')],
] as const)('%s', (compiler, moduleUrl) => {
  const native = { moduleUrl, runExternalCode: true }
  const options = () => ({
    generator: compiler,
    tsconfig: path.join(root, 'tsconfig.json'),
    dtsOnly: true,
    [compiler]: native,
  })

  test.each(['index.ts', 'Example.component'])(
    'content mapper: %s',
    async (entry) => {
      const { chunks } = await buildDts(path.join(root, entry), options())
      const declarations = chunks.filter((chunk) => chunk.type === 'chunk')
      expect(declarations.length).toBeGreaterThan(0)
      expect(declarations.map((chunk) => chunk.code).join('\n')).toContain(
        'name: string',
      )
    },
  )

  test.each(['index.ts', 'Example.component'])(
    'extensions default to the mapper package manifest: %s',
    async (entry) => {
      await writeFile(
        path.join(root, 'base.json'),
        JSON.stringify({
          contentMappers: [{ package: 'test-content-mapper' }],
        }),
      )
      const { snapshot } = await buildDts(path.join(root, entry), options())
      expect(snapshot).toContain('name: string')
    },
  )

  test('resolves the mapper package from the config that declares it', async () => {
    await mkdir(path.join(root, 'shared'))
    await writeFile(
      path.join(root, 'shared/base.json'),
      JSON.stringify({ contentMappers: [{ package: '../mapper' }] }),
    )
    await writeFile(
      path.join(root, 'tsconfig.json'),
      JSON.stringify({
        extends: './shared/base.json',
        include: ['index.ts', '*.component'],
      }),
    )
    const { snapshot } = await buildDts(
      path.join(root, 'Example.component'),
      options(),
    )
    expect(snapshot).toContain('name: string')
  })

  test('resolves the mapper package from a symlinked tsconfig', async () => {
    // TypeScript resolves the mapper from where the config is linked, as it
    // does for `include`.
    await mkdir(path.join(root, 'shared'))
    await writeFile(
      path.join(root, 'shared/tsconfig.json'),
      JSON.stringify({
        contentMappers: [{ package: './mapper' }],
        include: ['index.ts', '*.component'],
      }),
    )
    await symlink(
      path.join(root, 'shared/tsconfig.json'),
      path.join(root, 'linked.json'),
      'file',
    )
    const { snapshot } = await buildDts(path.join(root, 'Example.component'), {
      ...options(),
      tsconfig: path.join(root, 'linked.json'),
    })
    expect(snapshot).toContain('name: string')
  })

  test('reports a file outside the include of its mapper', async () => {
    await writeFile(
      path.join(root, 'base.json'),
      JSON.stringify({
        contentMappers: [
          {
            package: 'test-content-mapper',
            extensions: ['.component'],
            include: ['widgets/**/*'],
          },
        ],
      }),
    )
    await expect(
      buildDts(path.join(root, 'Example.component'), options()),
    ).rejects.toThrow('the `include` of a content mapper')
  })

  test('reports a mapper without extensions', async () => {
    await writeFile(
      path.join(root, 'base.json'),
      JSON.stringify({ contentMappers: [{ package: 'test-content-mapper' }] }),
    )
    await writeFile(
      path.join(root, 'mapper/package.json'),
      JSON.stringify({
        name: 'test-content-mapper',
        typescript: { contentMapper: { exec: ['node', 'server.mjs'] } },
      }),
    )
    await expect(
      buildDts(path.join(root, 'index.ts'), options()),
    ).rejects.toThrow("must specify 'extensions'")
  })

  test('reports a missing mapper package', async () => {
    await writeFile(
      path.join(root, 'base.json'),
      JSON.stringify({
        contentMappers: [
          { package: 'nonexistent-content-mapper', extensions: ['.component'] },
        ],
      }),
    )
    await expect(
      buildDts(path.join(root, 'index.ts'), options()),
    ).rejects.toThrow('could not be resolved')
  })

  test('reports mapper failures', async () => {
    await writeFile(path.join(root, 'Example.component'), 'MAPPER_ERROR')
    await expect(
      buildDts(path.join(root, 'Example.component'), options()),
    ).rejects.toThrow('failed to transform this file')
  })

  test('reports mapper diagnostics even when their codes match TypeScript syntax errors', async () => {
    await writeFile(
      path.join(root, 'Example.component'),
      'export const value = 1 // MAPPER_DIAGNOSTIC',
    )
    await expect(
      buildDts(path.join(root, 'Example.component'), options()),
    ).rejects.toThrow('Test mapper diagnostic')
  })

  test.each(['broken.ts', 'Broken.component'])(
    'ignores unrelated syntax errors in %s',
    async (fileName) => {
      await writeFile(path.join(root, fileName), 'export const broken = ;')
      await writeFile(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({
          extends: './base.json',
          include: ['*.ts', '*.component'],
        }),
      )
      const { snapshot } = await buildDts(
        path.join(root, 'Example.component'),
        options(),
      )
      expect(snapshot).toContain('name: string')
    },
  )

  test('declaration maps point to the original mapper source', async () => {
    const { chunks } = await buildDts(
      path.join(root, 'Example.component'),
      options(),
      {},
      { dir: path.join(root, 'dist') },
    )
    const map = findSourceMapChunk(chunks, 'Example.component.d.ts.map')
    expect(map.sources).toEqual(['../Example.component'])
    expect(map.mappings).not.toBe('')
  })

  test('rebuilds mapped sources from disk', async () => {
    const plugins = [dts(options())]
    const entry = path.join(root, 'Example.component')
    const first = await rolldownBuild(entry, plugins)
    expect(first.snapshot).toContain('name: string')
    await writeFile(
      entry,
      'export default function greet(count: number): number { return count }',
    )
    const rebuilt = await rolldownBuild(entry, plugins)
    expect(rebuilt.snapshot).toContain('count: number')
    expect(rebuilt.snapshot).not.toContain('name: string')
  })
})
