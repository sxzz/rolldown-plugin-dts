import { mkdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { buildDts, fixture, takeWarnings, writeFixtures } from '../utils.ts'

describe('tsc', () => {
  test('typescript compiler', async () => {
    const root = fixture('tsc/emit/multi-entry')
    const { snapshot } = await buildDts(
      [path.resolve(root, 'entry1.ts'), path.resolve(root, 'entry2.ts')],
      {
        dtsOnly: true,
        compilerOptions: {
          skipLibCheck: true,
          isolatedDeclarations: false,
        },
        generator: 'tsc',
      },
    )
    expect(snapshot.replaceAll(/\/\/#region.*/g, '')).toMatchSnapshot()
  })

  test('multi declarations', async () => {
    const { snapshot } = await buildDts(
      fixture('tsc/emit/multi-decls/index.ts'),
      {
        dtsOnly: true,
        compilerOptions: { isolatedDeclarations: false },
      },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('arktype', async () => {
    const { snapshot } = await buildDts(
      fixture('tsc/emit/arktype.ts'),
      {
        compilerOptions: {
          isolatedDeclarations: false,
        },
        dtsOnly: true,
      },
      { external: [/^arktype/] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('import JSON', async () => {
    const { snapshot } = await buildDts(
      fixture('tsc/emit/import-json/index.ts'),
      {
        compilerOptions: {
          isolatedDeclarations: false,
        },
        dtsOnly: true,
      },
    )

    expect(takeWarnings()).toEqual([])
    expect(snapshot).toMatchSnapshot()
  })

  test('rename infer', async () => {
    const { snapshot } = await buildDts(
      fixture('tsc/emit/infer-renaming.ts'),
      {
        compilerOptions: {
          isolatedDeclarations: false,
        },
        dtsOnly: true,
      },
      { external: ['zod'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('accessor in type literal', async () => {
    const { snapshot } = await buildDts(
      fixture('tsc/emit/accessor-in-type-literal.ts'),
      {
        generator: 'tsc',
        dtsOnly: true,
        compilerOptions: { isolatedDeclarations: false },
      },
    )
    expect(snapshot).toMatchSnapshot()
  })

  // https://github.com/sxzz/rolldown-plugin-dts/issues/425
  test('source files of a workspace package', async () => {
    const root = await writeFixtures({
      'core/package.json': JSON.stringify({
        name: '@fixture/core',
        type: 'module',
        exports: './index.ts',
      }),
      'core/index.ts': `import type { Options } from './options.ts'
export type Plugin = (options: Options) => void`,
      'core/options.ts': 'export interface Options { name: string }',
      'app/tsconfig.json': JSON.stringify({ include: ['*.ts'] }),
      'app/index.ts': `import type { Plugin } from '@fixture/core'
export const plugin: Plugin = () => {}`,
    })
    const app = path.join(root, 'app')
    const scope = path.join(app, 'node_modules/@fixture')
    await mkdir(scope, { recursive: true })
    await symlink(path.join(root, 'core'), path.join(scope, 'core'), 'junction')

    const { snapshot } = await buildDts(path.join(app, 'index.ts'), {
      cwd: app,
      generator: 'tsc',
      dtsOnly: true,
    })
    expect(snapshot).toMatchSnapshot()
  })
})
