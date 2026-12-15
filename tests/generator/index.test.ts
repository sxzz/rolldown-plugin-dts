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
import { expect, test } from 'vitest'
import { dts, type Generator, type Options } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'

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

  const { snapshot } = await rolldownBuild(
    fixture('fake-js/declarations/basic.ts'),
    [dts({ generator, tsconfig: false, dtsOnly: true })],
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
