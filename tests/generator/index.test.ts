import { symlink } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { buildDts, fixture, writeFixtures } from '../utils.ts'
import type { Generator, Options } from '../../src/index.ts'

test('custom generator', async () => {
  const calls: string[] = []
  const generator: Generator = {
    init() {
      calls.push('init')
    },
    addFile(_code, fileName) {
      calls.push(`addFile:${path.basename(fileName)}`)
    },
    emit(_code, fileName) {
      calls.push(`emit:${path.basename(fileName)}`)
      return { code: 'export declare const custom: true' }
    },
    dispose() {
      calls.push('dispose')
    },
  }

  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/basic.ts'),
    { generator, tsconfig: false, dtsOnly: true },
  )

  expect(snapshot).toContain('declare const custom: true')
  expect(calls).toStrictEqual([
    'init',
    'addFile:basic.ts',
    'emit:basic.ts',
    'dispose',
  ])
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
  const dir = await writeFixtures({
    'project/index.ts': 'export const value: number = 1',
    // `files` must still resolve from `project`, not from the link target.
    'shared.json': JSON.stringify({ files: ['index.ts'] }),
  })
  const project = path.join(dir, 'project')
  const alias = path.join(dir, 'alias')
  await symlink(
    path.join(dir, 'shared.json'),
    path.join(project, 'tsconfig.json'),
  )
  await symlink(project, alias, 'junction')

  const { snapshot } = await buildDts(path.join(project, 'index.ts'), {
    ...options,
    tsconfig: path.join(alias, 'tsconfig.json'),
    dtsOnly: true,
  })
  expect(snapshot).toContain('value: number')
})
