import { expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'

test('isolated declaration error', async () => {
  const error = await rolldownBuild(
    fixture('generator/oxc/isolated-decl-error.ts'),
    [
      dts({
        dtsOnly: true,
        generator: 'oxc',
      }),
    ],
  ).catch((error: any) => error)
  expect(String(error)).toContain(
    `Function must have an explicit return type annotation with --isolatedDeclarations.`,
  )
  expect(String(error)).toContain(`export function fn() {`)
})
