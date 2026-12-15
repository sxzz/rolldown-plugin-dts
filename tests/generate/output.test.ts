import { describe, expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'

test('input alias', async () => {
  const root = fixture('generate/output/alias')
  const { snapshot, chunks } = await rolldownBuild(
    // A mapping from output chunk names to input files. This mapping should
    // be used in both JS and DTS outputs.
    {
      output1: 'input1.ts',
      'output2/index': 'input2.ts',
    },
    [dts()],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  // The JS output and DTS output should have the same structure
  expect(fileNames).toContain('output1.d.ts')
  expect(fileNames).toContain('output1.js')
  expect(fileNames).toContain('output2/index.d.ts')
  expect(fileNames).toContain('output2/index.js')

  expect(snapshot).toMatchSnapshot()
})

test('entry option - include glob', async () => {
  const root = fixture('generate/output/alias')
  const { chunks } = await rolldownBuild(
    {
      output1: 'input1.ts',
      'output2/index': 'input2.ts',
    },
    [dts({ entry: 'input1.ts', cwd: root })],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  expect(fileNames).toContain('output1.d.ts')
  expect(fileNames).toContain('output1.js')
  expect(fileNames).toContain('output2/index.js')
  expect(fileNames).not.toContain('output2/index.d.ts')
})

test('entry option - negation glob', async () => {
  const root = fixture('generate/output/alias')
  const { chunks } = await rolldownBuild(
    {
      output1: 'input1.ts',
      'output2/index': 'input2.ts',
    },
    [
      dts({
        entry: ['**/*.ts', '!input2.ts'],
        cwd: root,
      }),
    ],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  expect(fileNames).toContain('output1.d.ts')
  expect(fileNames).toContain('output1.js')
  expect(fileNames).toContain('output2/index.js')
  expect(fileNames).not.toContain('output2/index.d.ts')
})

test('entry option - does not add non-entry files', async () => {
  const root = fixture('generate/output/alias')
  const { chunks } = await rolldownBuild(
    { output1: 'input1.ts' },
    [dts({ entry: '**/*.ts', cwd: root })],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  // `input2.ts` and `shared.ts` match, but are only imported by the entry.
  expect(fileNames).toEqual(['output1.d.ts', 'output1.js'])
})

describe('entryFileNames', () => {
  test('.mjs -> .d.mts', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('fake-js/declarations/basic.ts')],
      [dts()],
      {},
      {
        entryFileNames: '[name].mjs',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['basic.d.mts', 'basic.mjs'])
  })

  test('.cjs -> .d.cts', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('fake-js/declarations/basic.ts')],
      [dts()],
      {},
      {
        entryFileNames: '[name].cjs',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['basic.cjs', 'basic.d.cts'])
  })

  test('.mjs -> .d.mts with custom chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { custom: fixture('fake-js/declarations/basic.ts') },
      [dts()],
      {},
      { entryFileNames: '[name].mjs' },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['custom.d.mts', 'custom.mjs'])
  })

  test('preserves invalid extension', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('fake-js/declarations/basic.ts')],
      [dts()],
      {},
      {
        entryFileNames: '[name].invalid',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['basic.d.invalid', 'basic.invalid'])
  })

  test('same-name output (for JS & DTS)', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('generate/output/same-name/index.ts')],
      [dts()],
      {},
      {
        preserveModules: true,
        entryFileNames: 'foo.d.ts',
      },
    )

    expect(chunks.every((chunk) => chunk.fileName.endsWith('.d.ts'))).toBe(true)
  })
})
