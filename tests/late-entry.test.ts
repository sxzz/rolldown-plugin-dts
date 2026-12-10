import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { rolldownBuild } from '@sxzz/test-utils'
import { expect, test } from 'vitest'
import { dts } from '../src/index.ts'
import { fixture } from './utils.ts'
import type { Plugin } from 'rolldown'

test('keeps declaration exports when an import reaches an entry first', async () => {
  const cwd = fixture('late-entry')
  const { promise, resolve } = Promise.withResolvers<void>()
  const delayEntry: Plugin = {
    name: 'delay-entry',
    async resolveId(source, importer, { isEntry }) {
      if (source === './extra.ts' && !importer && isEntry) await promise
    },
    transform: {
      order: 'post',
      handler(_code, id) {
        if (path.basename(id) === 'extra.ts') resolve()
      },
    },
  }

  const { chunks } = await rolldownBuild(
    ['./index.ts', './extra.ts'],
    [delayEntry, dts({ cwd, generator: 'oxc', tsconfig: false })],
    { cwd, treeshake: true },
    { preserveModules: true },
  )

  expect(chunks.find((chunk) => chunk.fileName === 'extra.d.ts')).toMatchObject(
    {
      exports: ['kept', 'missing'],
    },
  )
})

test('does not emit declarations for a local file shadowing a bare entry', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'dts-bare-entry-'))
  try {
    await mkdir(path.join(cwd, 'pkg'))
    await mkdir(path.join(cwd, 'node_modules/pkg'), { recursive: true })
    await Promise.all([
      writeFile(
        path.join(cwd, 'index.ts'),
        "export { kept } from './pkg/extra'",
      ),
      writeFile(path.join(cwd, 'pkg/extra.ts'), 'export const kept = 2'),
      writeFile(
        path.join(cwd, 'node_modules/pkg/extra.ts'),
        'export const kept = 8',
      ),
    ])

    const { chunks } = await rolldownBuild(
      ['./index.ts', 'pkg/extra.ts'],
      [dts({ cwd, generator: 'oxc', tsconfig: false })],
      { cwd, treeshake: true },
    )

    expect(chunks.map((chunk) => chunk.fileName).toSorted()).toEqual([
      'extra.js',
      'index.d.ts',
      'index.js',
    ])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
