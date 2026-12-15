import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { dts } from '../src/index.ts'
import { fixture, rolldownBuild, takeWarnings } from './utils.ts'

const dirname = path.dirname(fileURLToPath(import.meta.url))

describe('dts input', () => {
  test('input array', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [fixture('dts-input/dts-input.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(chunks[0].fileName).toBe('dts-input.d.ts')
    expect(snapshot).toMatchSnapshot()
  })

  test('binding patterns in variable declarations', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/dts-binding-pattern.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('renamed bindings in binding patterns', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/binding-pattern-rename/index.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/index.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed external imports from namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/index.d.ts')],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from dotted namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/dotted.d.ts')],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from namespace members named like a type parameter', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/type-param.d.ts')],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from nested namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/nested.d.ts')],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from destructured namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/destructured.d.ts')],
      [dts({ dtsOnly: true })],
      { external: ['./handler.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('bundles namespace members named with reserved words', async () => {
    const { snapshot } = await rolldownBuild(
      [fixture('dts-input/namespace-shadowed-import/reserved.d.ts')],
      [dts({ dtsOnly: true })],
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('warns for CommonJS dts input syntax', async () => {
    await rolldownBuild(
      [
        path.resolve(
          dirname,
          'rollup-plugin-dts/issue-89-import-equals/index.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
    )

    const warnings = takeWarnings()
    expect(warnings).toHaveLength(2)
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('index.d.ts uses CommonJS dts syntax'),
        expect.stringContaining('bar.d.ts uses CommonJS dts syntax'),
      ]),
    )
    expect(warnings.join('\n')).toContain(
      'rolldown-plugin-dts does not support bundling CommonJS dts input',
    )
  })

  test('warns to externalize CommonJS dts dependencies', async () => {
    const root = fixture('dts-input/cjs-dts-dep-warning')

    await rolldownBuild(
      [path.join(root, 'index.d.ts')],
      [dts({ dtsOnly: true })],
      {
        cwd: root,
      },
    )

    const warnings = takeWarnings()
    expect(warnings).toHaveLength(2)
    // The module is still bundled, so its CommonJS exports are missing.
    expect(warnings).toContainEqual(
      expect.stringContaining(
        '[IMPORT_IS_UNDEFINED] Import `Value` will always be undefined',
      ),
    )
    const cjsWarning =
      warnings.find((warning) =>
        warning.includes('node_modules/cjs-dts-dep/index.d.ts'),
      ) ?? ''

    expect(cjsWarning).toContain('uses CommonJS dts syntax')
    expect(cjsWarning).toContain('Please mark this module as external')
  })

  test('resolves the ESM types of a dual package', async () => {
    const root = fixture('dts-input/dual-types-dep')

    const { chunks } = await rolldownBuild(
      [path.join(root, 'index.d.ts')],
      [dts({ dtsOnly: true })],
      { cwd: root },
    )
    expect(chunks[0].code).toContain("'esm'")
    expect(chunks[0].code).not.toContain("'cjs'")
  })

  test('preserves external CommonJS dts import types', async () => {
    const root = fixture('dts-input/cjs-dts-dep-external')

    const { chunks } = await rolldownBuild(
      [path.join(root, 'index.d.ts')],
      [dts({ dtsOnly: true })],
      {
        cwd: root,
        external: 'cjs-dts-dep',
      },
    )
    expect(takeWarnings()).toEqual([])
    expect(chunks[0].code).toContain(
      "declare const useDep: (dep: import('cjs-dts-dep')) => void",
    )
  })

  test('input object', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      { index: fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
    expect(snapshot).toMatchSnapshot()
  })

  test('.d in chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d': fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
  })

  test('full extension in chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d.mts': fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.mts')
  })

  test('custom entryFileNames with .d', async () => {
    const { chunks } = await rolldownBuild(
      { index: fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: '[name].d.cts',
      },
    )
    expect(chunks[0].fileName).toBe('index.d.cts')
  })

  test('custom entryFileNames without .d', async () => {
    const { chunks } = await rolldownBuild(
      [fixture('dts-input/dts-input.d.ts')],
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].mts' },
    )
    expect(chunks[0].fileName).toBe('dts-input.d.mts')
  })

  test('custom entryFileNames function', async () => {
    const { chunks } = await rolldownBuild(
      { index: fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: () => '[name].mts',
      },
    )
    expect(chunks[0].fileName).toBe('index.d.mts')
  })

  test('invalid entryFileNames gets overridden with stripped .d', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d': fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].invalid' },
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
  })

  test('invalid entryFileNames gets overridden and preserves subextension', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.asdf': fixture('dts-input/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].invalid' },
    )
    expect(chunks[0].fileName).toBe('index.asdf.d.ts')
  })

  test('default chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        fixture('dts-input/multi-input/input1.d.ts'),
        fixture('dts-input/multi-input/input2.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: '[name].mts',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toMatchInlineSnapshot(`
      [
        "input1.d.mts",
        "input2.d.mts",
        "types-RNYvPRwl.d.ts",
      ]
    `)

    expect(snapshot).toMatchSnapshot()
  })

  test('custom chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        fixture('dts-input/multi-input/input1.d.ts'),
        fixture('dts-input/multi-input/input2.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        chunkFileNames: 'chunks/[hash]-[name].ts',
      },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toMatchInlineSnapshot(`
      [
        "chunks/RNYvPRwl-types.d.ts",
        "input1.d.ts",
        "input2.d.ts",
      ]
    `)

    expect(snapshot).toMatchSnapshot()
  })
})
