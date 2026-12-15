import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { buildDts, fixture, takeWarnings } from '../utils.ts'

describe('dts input', () => {
  test('binding patterns in variable declarations', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/dts-binding-pattern.d.ts')],
      { dtsOnly: true },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('renamed bindings in binding patterns', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/binding-pattern-rename/index.d.ts')],
      { dtsOnly: true },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from namespace members', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/namespace-shadowed-import/index.d.ts')],
      { dtsOnly: true },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed external imports from namespace members', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/namespace-shadowed-import/index.d.ts')],
      { dtsOnly: true },
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from dotted namespace members', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/namespace-shadowed-import/dotted.d.ts')],
      { dtsOnly: true },
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from namespace members named like a type parameter', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/namespace-shadowed-import/type-param.d.ts')],
      { dtsOnly: true },
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from nested namespace members', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/namespace-shadowed-import/nested.d.ts')],
      { dtsOnly: true },
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from destructured namespace members', async () => {
    const { snapshot } = await buildDts(
      [
        fixture(
          'fake-js/dts-input/namespace-shadowed-import/destructured.d.ts',
        ),
      ],
      { dtsOnly: true },
      { external: ['./handler.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('bundles namespace members named with reserved words', async () => {
    const { snapshot } = await buildDts(
      [fixture('fake-js/dts-input/namespace-shadowed-import/reserved.d.ts')],
      { dtsOnly: true },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('warns for CommonJS dts input syntax', async () => {
    await buildDts(
      [
        path.resolve(
          import.meta.dirname,
          '../rollup-plugin-dts/issue-89-import-equals/index.d.ts',
        ),
      ],
      { dtsOnly: true },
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
    const root = fixture('fake-js/dts-input/cjs-dts-dep-warning')

    await buildDts(
      [path.join(root, 'index.d.ts')],
      { dtsOnly: true },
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

  test('preserves external CommonJS dts import types', async () => {
    const root = fixture('fake-js/dts-input/cjs-dts-dep-external')

    const { chunks } = await buildDts(
      [path.join(root, 'index.d.ts')],
      { dtsOnly: true },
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
})
