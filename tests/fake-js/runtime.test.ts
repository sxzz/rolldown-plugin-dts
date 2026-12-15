import { describe, expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'

// `rolldownBuild` disables tree-shaking, so Rolldown includes its whole
// runtime. Without code splitting, the runtime is inlined into the chunk.
test('drops the inlined runtime import', async () => {
  const { snapshot } = await rolldownBuild(
    fixture('fake-js/declarations/declare-module.ts'),
    [dts({ dtsOnly: true })],
    { platform: 'node' },
    { codeSplitting: false },
  )
  expect(snapshot).not.toContain('node:module')
  expect(snapshot).toContain('declare module "virtual"')
})

test('keeps createRequire imported by declarations', async () => {
  const { snapshot } = await rolldownBuild(
    fixture('fake-js/runtime/runtime-create-require.d.ts'),
    [dts({ dtsOnly: true })],
    { platform: 'node' },
    { codeSplitting: false },
  )
  expect(snapshot).toContain('import { createRequire } from "node:module"')
  expect(snapshot).toContain('typeof createRequire')
})

describe('rolldown runtime chunk', () => {
  test('removed when only used by dts chunks', async () => {
    const { chunks } = await rolldownBuild(
      fixture('fake-js/runtime/runtime-dts-only/index.ts'),
      [dts()],
      {},
      { preserveModules: true },
    )
    expect(chunks.map((chunk) => chunk.fileName).toSorted()).toStrictEqual([
      'index.d.ts',
      'index.js',
      'worker.d.ts',
    ])
    const workerChunk = chunks.find((chunk) => chunk.fileName === 'worker.d.ts')
    expect(workerChunk?.type === 'chunk' && workerChunk.imports).toEqual([])
  })

  test('kept when used by js chunks', async () => {
    const { chunks } = await rolldownBuild(
      fixture('fake-js/runtime/runtime-js/index.ts'),
      [dts()],
      {},
      { preserveModules: true },
    )
    expect(chunks.map((chunk) => chunk.fileName)).toContain(
      '_virtual/_rolldown/runtime.js',
    )
  })

  test('helper import dropped with keepNames', async () => {
    const { chunks } = await rolldownBuild(
      fixture('fake-js/runtime/runtime-dts-only/index.ts'),
      [dts()],
      {},
      { preserveModules: true, keepNames: true },
    )
    expect(chunks.map((chunk) => chunk.fileName).toSorted()).toStrictEqual([
      'index.d.ts',
      'index.js',
      'worker.d.ts',
    ])
    for (const chunk of chunks) {
      if (chunk.type === 'chunk' && chunk.fileName.endsWith('.d.ts')) {
        expect(chunk.code).not.toContain('__name')
      }
    }
  })

  test('helper import dropped from dts with keepNames when used by js chunks', async () => {
    const { chunks } = await rolldownBuild(
      fixture('generate/source-map/basic/index.ts'),
      [dts()],
      {},
      { preserveModules: true, keepNames: true },
    )
    expect(chunks.map((chunk) => chunk.fileName)).toContain(
      '_virtual/_rolldown/runtime.js',
    )
    for (const chunk of chunks) {
      if (chunk.type === 'chunk' && chunk.fileName.endsWith('.d.ts')) {
        expect(chunk.code).not.toContain('runtime')
      }
    }
  })
})
