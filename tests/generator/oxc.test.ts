import { expect, test } from 'vitest'
import { buildDts, fixture } from '../utils.ts'

test('isolated declaration error', async () => {
  const error = await buildDts(
    fixture('generator/oxc/isolated-decl-error.ts'),
    {
      dtsOnly: true,
      generator: 'oxc',
    },
  ).catch((error: any) => error)
  expect(String(error)).toContain(
    `Function must have an explicit return type annotation with --isolatedDeclarations.`,
  )
  expect(String(error)).toContain(`export function fn() {`)
})
