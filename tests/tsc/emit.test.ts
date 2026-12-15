import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { fixture, rolldownBuild, takeWarnings } from '../utils.ts'

describe('tsc', () => {
  test('typescript compiler', async () => {
    const root = fixture('tsc/emit/multi-entry')
    const { snapshot } = await rolldownBuild(
      [path.resolve(root, 'entry1.ts'), path.resolve(root, 'entry2.ts')],
      [
        dts({
          dtsOnly: true,
          compilerOptions: {
            skipLibCheck: true,
            isolatedDeclarations: false,
          },
          generator: 'tsc',
        }),
      ],
    )
    expect(snapshot.replaceAll(/\/\/#region.*/g, '')).toMatchSnapshot()
  })

  test('multi declarations', async () => {
    const { snapshot } = await rolldownBuild(
      fixture('tsc/emit/multi-decls/index.ts'),
      [
        dts({
          dtsOnly: true,
          compilerOptions: { isolatedDeclarations: false },
        }),
      ],
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('arktype', async () => {
    const { snapshot } = await rolldownBuild(
      fixture('tsc/emit/arktype.ts'),
      [
        dts({
          compilerOptions: {
            isolatedDeclarations: false,
          },
          dtsOnly: true,
        }),
      ],
      { external: [/^arktype/] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('import JSON', async () => {
    const { snapshot } = await rolldownBuild(
      fixture('tsc/emit/import-json/index.ts'),
      [
        dts({
          compilerOptions: {
            isolatedDeclarations: false,
          },
          dtsOnly: true,
        }),
      ],
    )

    expect(takeWarnings()).toEqual([])
    expect(snapshot).toMatchSnapshot()
  })

  test('rename infer', async () => {
    const { snapshot } = await rolldownBuild(
      fixture('tsc/emit/infer-renaming.ts'),
      [
        dts({
          compilerOptions: {
            isolatedDeclarations: false,
          },
          dtsOnly: true,
        }),
      ],
      { external: ['zod'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('accessor in type literal', async () => {
    const { snapshot } = await rolldownBuild(
      fixture('tsc/emit/accessor-in-type-literal.ts'),
      [
        dts({
          generator: 'tsc',
          dtsOnly: true,
          compilerOptions: { isolatedDeclarations: false },
        }),
      ],
    )
    expect(snapshot).toMatchSnapshot()
  })
})
