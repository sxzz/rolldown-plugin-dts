import path from 'node:path'
import { expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { buildDts, fixture, rolldownBuild, takeWarnings } from '../utils.ts'

test('basic', async () => {
  const { snapshot } = await buildDts(fixture('fake-js/declarations/basic.ts'))
  expect(snapshot).toMatchSnapshot()
})

test('tsx', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/tsx.tsx'),
    {},
    { external: ['react/jsx-runtime'] },
  )
  expect(snapshot).toMatchSnapshot()
})

test('tree-shaking', async () => {
  const { snapshot } = await rolldownBuild(
    fixture('fake-js/declarations/tree-shaking/index.ts'),
    [
      dts(),
      {
        name: 'external-node',
        resolveId(id) {
          if (id.startsWith('node:'))
            return { id, external: true, moduleSideEffects: false }
        },
      },
    ],
    { treeshake: true },
  )
  expect(snapshot).matchSnapshot()
})

test('tree-shaking namespace import referenced by qualified name', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/tree-shaking-qualified-name/index.ts'),
    { dtsOnly: true },
    {
      treeshake: {
        moduleSideEffects: false,
      },
      external: /^node:.*/,
    },
  )
  expect(snapshot).matchSnapshot()
  expect(snapshot).not.toContain('node:http')
  expect(snapshot).not.toContain('foo')
})

test('type-only export', async () => {
  const { snapshot } = await buildDts(
    [fixture('fake-js/declarations/type-only-export/index.ts')],
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
})

// The names come from an external `export *`, so their type-only-ness is
// only known from the re-exports in between.
test('type-only export of external names', async () => {
  const { snapshot } = await buildDts(
    [fixture('fake-js/declarations/type-only-export-external/index.d.ts')],
    { dtsOnly: true },
    { external: ['external-pkg'] },
  )
  expect(snapshot).toContain('export type { Direct, ViaStar }')
})

test('type-only export all of an external module through a local module', async () => {
  const { snapshot } = await buildDts(
    [fixture('fake-js/declarations/type-only-export-all-external/index.ts')],
    { dtsOnly: true },
    { external: ['type-only-pkg', 'value-pkg'] },
  )
  expect(snapshot).toContain('export type * from "type-only-pkg";')
  // also exported as a value through another local module
  expect(snapshot).toContain('export * from "value-pkg";')
  expect(snapshot).not.toContain('export type * from "value-pkg";')
})

test('cjs exports', async () => {
  {
    const { snapshot } = await rolldownBuild(
      [fixture('fake-js/declarations/cjs-exports.ts')],
      [],
      {},
      { format: 'cjs', exports: 'auto' },
    )
    expect(snapshot).toMatchSnapshot()
  }

  {
    const { snapshot } = await buildDts(
      [fixture('fake-js/declarations/cjs-exports.ts')],
      { dtsOnly: true, cjsDefault: true },
    )
    expect(snapshot).toMatchSnapshot()
  }

  // `export =` wins over an inline `export default`
  {
    const { snapshot } = await buildDts(
      [fixture('fake-js/declarations/cjs-default-decl.ts')],
      { dtsOnly: true, cjsDefault: true },
    )
    expect(snapshot).toContain('export = Foo;')
  }

  // `export =` is invalid once the module exports anything else
  {
    const { snapshot } = await buildDts(
      [fixture('fake-js/declarations/cjs-default-mixed.ts')],
      { dtsOnly: true, cjsDefault: true },
    )
    expect(snapshot).not.toContain('export =')
    expect(snapshot).toMatchSnapshot()
  }
})

test('declare module', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/declare-module.ts'),
    {
      dtsOnly: true,
    },
    { platform: 'node' },
  )
  expect(snapshot).toMatchSnapshot()
})

test('re-export from lib', async () => {
  const cwd = fixture('fake-js/declarations/re-export-lib')
  const { snapshot: onlyA } = await buildDts(
    ['a.ts'],
    { dtsOnly: true },
    { cwd },
  )
  const { snapshot: onlyB } = await buildDts(
    ['b.ts'],
    { dtsOnly: true },
    { cwd },
  )
  const { snapshot: both } = await buildDts(
    ['a.ts', 'b.ts'],
    { dtsOnly: true },
    { cwd },
  )
  expect(onlyA).toMatchSnapshot('onlyA')
  expect(onlyB).toMatchSnapshot('onlyB')
  expect(both).toMatchSnapshot('both')
})

// #354
test('namespace of a module re-exporting from lib', async () => {
  const cwd = fixture('fake-js/declarations/namespace-re-export-lib')
  const { snapshot } = await buildDts(['index.ts'], { dtsOnly: true }, { cwd })
  expect(snapshot).toContain('declare namespace lib_d_exports')
  expect(snapshot).toMatchSnapshot()
})

test('cyclic import', async () => {
  const cwd = fixture('fake-js/declarations/cyclic-import')
  const { snapshot } = await buildDts(
    ['a.ts', 'b.ts'],
    { dtsOnly: true },
    { cwd },
  )
  expect(snapshot).toMatchSnapshot()
})

test('side effects', async () => {
  const { snapshot, chunks } = await buildDts(
    fixture('fake-js/declarations/side-effects/index.ts'),
    {
      dtsOnly: true,
      sideEffects: true,
    },
    {},
    { preserveModules: true },
  )
  const modChunk = chunks.find((chunk) => chunk.fileName === 'mod.d.ts')
  if (modChunk?.type !== 'chunk') {
    throw new Error('Expected mod.d.ts to be an output chunk')
  }
  expect(modChunk.code).toContain('export {}')
  expect(snapshot).toMatchSnapshot()
})

test('infer type parameter', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/infer-type-param.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
  // Ensure type parameter U is not renamed to U$1
  expect(snapshot).toContain('Fn1<U = unknown>')
  expect(snapshot).not.toContain('U$1')
})

test('infer false branch', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/infer-false-branch/index.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
  expect(snapshot).toContain(
    'T extends Array<infer U> ? (T extends Array<infer U2> ? U2 : U) : ',
  )
})

test('sub namespace', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/sub-namespace.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
})

test('deterministic namespace import index', async () => {
  const cwd = fixture('fake-js/declarations/import-type-multi')
  // Build multiple times to verify deterministic output
  const results: string[] = []
  for (let i = 0; i < 3; i++) {
    const { snapshot } = await buildDts(
      ['a.d.ts', 'b.d.ts', 'c.d.ts'],
      {
        dtsOnly: true,
        tsconfig: path.resolve(cwd, 'tsconfig.json'),
      },
      { cwd },
    )
    results.push(snapshot)
    expect(snapshot).toMatchSnapshot()
  }

  // All results should be identical
  expect(results[0]).toBe(results[1])
  expect(results[1]).toBe(results[2])
  expect(results[0]).toContain("import('stub_lib').LibType")
  expect(results[0]).not.toContain('import * as _$stub_lib from "stub_lib"')
  expect(results[0]).not.toContain('stub_lib0')
})

test('decorators', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/decorator.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
})

test('method signature', async () => {
  const root = fixture('fake-js/declarations/method-signature')
  const { snapshot } = await buildDts(path.resolve(root, 'index.ts'), {
    dtsOnly: true,
  })
  expect(snapshot).toMatchSnapshot()
})

test('import = syntax', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/import-equals.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
  expect(takeWarnings()).toEqual([
    expect.stringContaining('import-equals.d.ts uses CommonJS dts syntax'),
  ])
})

test('declaration with export', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/export-decl.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
})

test('inline exports keep other declarations private', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/export-decl-private.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toMatchSnapshot()
})

test('file doc comment before an import', async () => {
  const { snapshot } = await buildDts(
    fixture('fake-js/declarations/file-doc-comment/index.ts'),
    { dtsOnly: true },
  )
  expect(snapshot).toContain('Docs for this entry point.')
  // only the entry's own comment, not those of the modules it inlines
  expect(snapshot).not.toContain('Docs for an inlined module.')
  expect(snapshot).toMatchSnapshot()
})
