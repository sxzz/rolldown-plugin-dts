import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { buildDts, fixture } from '../utils.ts'

describe('tsc', () => {
  test('jsdoc', async () => {
    const { snapshot } = await buildDts(
      fixture('tsc/jsdoc/jsdoc.ts'),
      { generator: 'tsc' },
      { external: ['rolldown'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('jsdoc members', async () => {
    const { snapshot } = await buildDts(fixture('tsc/jsdoc/jsdoc-members.ts'), {
      generator: 'tsc',
    })
    expect(snapshot).toMatchSnapshot()
  })

  test('jsdoc in js', async () => {
    const root = fixture('tsc/jsdoc/jsdoc-js')
    const { snapshot } = await buildDts(path.resolve(root, 'main.js'), {
      tsconfig: path.resolve(root, 'tsconfig.json'),
      dtsOnly: true,
    })
    expect(snapshot).toMatchSnapshot()
  })
})
