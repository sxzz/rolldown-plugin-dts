import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { buildDts, fixture, takeWarnings } from '../utils.ts'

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
})
