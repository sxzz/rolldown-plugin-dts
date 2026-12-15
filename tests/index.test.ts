import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePath, rolldownBuild } from '@sxzz/test-utils'
import { describe, expect, test, vi } from 'vitest'
import {
  dts,
  resolveOptions,
  type Generator,
  type Options,
} from '../src/index.ts'
import type { Plugin, TransformResult } from 'rolldown'

const dirname = path.dirname(fileURLToPath(import.meta.url))

test('basic', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/basic.ts'),
    [dts()],
  )
  expect(snapshot).toMatchSnapshot()
})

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
    path.resolve(dirname, 'fixtures/basic.ts'),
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

test('tsx', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/tsx.tsx'),
    [dts()],
  )
  expect(snapshot).toMatchSnapshot()
})

test('resolve dependencies', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/resolve-dep.ts'),
    [
      dts({
        generator: 'oxc',
        dtsOnly: true,
      }),
    ],
    { external: ['rolldown'] },
  )
  expect(snapshot).contain('type TsconfigResult')
  expect(snapshot).not.contain('node_modules/rolldown')
})

test('resolve dts', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/resolve-dts/index.ts'),
    [dts()],
  )
  expect(snapshot).matchSnapshot()
})

test('resolve dts keeps the package type of source files', async () => {
  const root = path.resolve(dirname, 'fixtures/source-package-type')
  const loaded = Promise.withResolvers<void>()
  const { chunks } = await rolldownBuild(path.join(root, 'index.ts'), [
    dts({ cwd: root }),
    {
      name: 'declaration-first',
      load(id) {
        if (path.normalize(id) === path.join(root, 'a.ts')) loaded.resolve()
      },
      async transform(_code, id) {
        if (path.normalize(id) === path.join(root, 'b.ts')) await loaded.promise
      },
    },
  ])
  const js = chunks.find(
    (chunk) => chunk.type === 'chunk' && chunk.fileName === 'index.js',
  )
  if (!js || js.type !== 'chunk') throw new Error('Missing index.js output')
  const url = `data:text/javascript,${encodeURIComponent(js.code)}`
  const { value } = await import(/* @vite-ignore */ url)
  expect(value).toEqual({ __esModule: true, default: 'default-field' })
})

describe('resolve paths', () => {
  test.each(['oxc', 'tsc'] as const)('resolver: %s', async (resolver) => {
    const root = path.resolve(dirname, 'fixtures/paths')
    const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
      dts({
        generator: 'oxc',
        dtsOnly: true,
        tsconfig: path.resolve(root, 'tsconfig.json'),
        resolver,
      }),
    ])
    expect(snapshot).toMatchSnapshot()
  })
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

// Test alias mapping based on rolldown input option
test('input alias', async () => {
  const root = path.resolve(dirname, 'fixtures/alias')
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
  const root = path.resolve(dirname, 'fixtures/alias')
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
  const root = path.resolve(dirname, 'fixtures/alias')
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
  const root = path.resolve(dirname, 'fixtures/alias')
  const { chunks } = await rolldownBuild(
    { output1: 'input1.ts' },
    [dts({ entry: '**/*.ts', cwd: root })],
    { cwd: root },
  )
  const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()

  // `input2.ts` and `shared.ts` match, but are only imported by the entry.
  expect(fileNames).toEqual(['output1.d.ts', 'output1.js'])
})

test('isolated declaration error', async () => {
  const error = await rolldownBuild(
    path.resolve(dirname, 'fixtures/isolated-decl-error.ts'),
    [
      dts({
        dtsOnly: true,
        generator: 'oxc',
      }),
    ],
  ).catch((error: any) => error)
  expect(String(error)).toContain(
    `Function must have an explicit return type annotation with --isolatedDeclarations.`,
  )
  expect(String(error)).toContain(`export function fn() {`)
})

test('tree-shaking', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/tree-shaking/index.ts'),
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
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/tree-shaking-qualified-name/index.ts'),
    [dts({ dtsOnly: true })],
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

test('deprecated options map to dtsOnly', () => {
  for (const key of ['dtsInput', 'emitDtsOnly'] as const) {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    expect(resolveOptions({ [key]: true, logger }).dtsOnly).toBe(true)
    expect(logger.warn).toHaveBeenCalledWith(
      `The \`${key}\` option is deprecated. Use \`dtsOnly\` instead.`,
    )
  }
})

test('dtsOnly rejects entry', () => {
  for (const options of [
    { dtsOnly: true },
    { dtsInput: true },
    { emitDtsOnly: true },
  ]) {
    expect(() =>
      resolveOptions({
        ...options,
        entry: 'src/*.ts',
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      }),
    ).toThrow('The `entry` option cannot be combined with `dtsOnly`')
  }
})

test('dtsOnly accepts source and declaration entries together', async () => {
  const { chunks } = await rolldownBuild(
    [
      path.resolve(dirname, 'fixtures/basic.ts'),
      path.resolve(dirname, 'fixtures/dts-input.d.ts'),
    ],
    [dts({ dtsOnly: true })],
  )
  expect(chunks.map((chunk) => chunk.fileName).toSorted()).toEqual([
    'basic.d.ts',
    'dts-input.d.ts',
  ])
})

test.each<[string, RegExp, RegExp]>([
  ['[name].d.ts', /^basic\.d\.ts$/, /^dts-input\.d\.ts$/],
  ['[name].d.mts', /^basic\.d\.mts$/, /^dts-input\.d\.mts$/],
  ['[name].ts', /^basic\.d\.ts$/, /^dts-input\.d\.ts$/],
  ['[name].mjs', /^basic\.d\.mts$/, /^dts-input\.d\.mts$/],
  [
    'types/[name]-[hash].d.ts',
    /^types\/basic-[\w-]+\.d\.ts$/,
    /^types\/dts-input-[\w-]+\.d\.ts$/,
  ],
])(
  'dtsOnly with entryFileNames %s does not duplicate `.d`',
  async (entryFileNames, sourceFile, declarationFile) => {
    const { chunks } = await rolldownBuild(
      [
        path.resolve(dirname, 'fixtures/basic.ts'),
        path.resolve(dirname, 'fixtures/dts-input.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames },
    )
    const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(fileNames).toHaveLength(2)
    expect(fileNames[0]).toMatch(sourceFile)
    expect(fileNames[1]).toMatch(declarationFile)
  },
)

test('dtsOnly keeps code added by later transforms out of declarations', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/basic.ts'),
    [
      {
        name: 'inject-import',
        transform(code, id) {
          if (!id.endsWith('basic.ts')) return
          return `import { ref } from 'vue'\nref()\n${code}`
        },
      },
      dts({ dtsOnly: true }),
    ],
    { external: ['vue'] },
  )
  expect(snapshot).not.toContain('vue')
  expect(snapshot).toContain('export declare const foo: number')
})

test.each([undefined, true, {}])(
  'dtsOnly drops unused external imports (treeshake: %o)',
  async (treeshake) => {
    const { snapshot } = await rolldownBuild(
      path.resolve(dirname, 'fixtures/dts-only-unused-external/index.d.ts'),
      [dts({ dtsOnly: true })],
      { platform: 'node', treeshake },
    )
    expect(snapshot).not.toContain('node:http')
    expect(snapshot).toContain('type A = string')
  },
)

test('dtsOnly keeps global augmentations of side-effect imports', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'rollup-plugin-dts/extend-global-module/index.d.ts'),
    [dts({ dtsOnly: true, tsconfig: false })],
    { treeshake: undefined },
  )
  expect(snapshot).toContain('second2: Second')
  expect(snapshot).toContain('declare module "foobar"')
})

test('keeps untyped JS dependencies external with emitJs', async () => {
  const root = path.resolve(dirname, 'fixtures/emit-js-untyped-dep')

  const { chunks } = await rolldownBuild(
    [path.join(root, 'index.ts')],
    [dts({ emitJs: true, tsconfig: false, dtsOnly: true })],
    { cwd: root },
  )
  expect(chunks[0].code).toContain('from "untyped-dep"')
})

describe('dts input', () => {
  test('input array', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/dts-input.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(chunks[0].fileName).toBe('dts-input.d.ts')
    expect(snapshot).toMatchSnapshot()
  })

  test('binding patterns in variable declarations', async () => {
    const { snapshot } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/dts-binding-pattern.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('renamed bindings in binding patterns', async () => {
    const { snapshot } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/dts-binding-pattern-rename/index.d.ts')],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/index.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      {},
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed external imports from namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/index.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from dotted namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/dotted.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from namespace members named like a type parameter', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/type-param.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from nested namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/nested.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { external: ['./dep.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('deconflicts renamed imports from destructured namespace members', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/destructured.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { external: ['./handler.js'] },
    )
    expect(snapshot).toMatchSnapshot()
  })

  test('bundles namespace members named with reserved words', async () => {
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-shadowed-import/reserved.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
    )
    expect(snapshot).toMatchSnapshot()
  })

  test.each([
    'index',
    'qualified',
    'local',
    'merged',
    'type-shadowed',
    'private-merged',
    'private-nested',
    'private-renamed',
    'private-nested-blocks',
    'type-export',
    'type-export-specifier',
  ])(
    'retains declarations referenced by namespace import aliases (%s)',
    async (input) => {
      /// @case A namespace exports an import-equals alias to a named or namespace import.
      /// @expect Module dependencies survive and namespace-local aliases keep their original binding.
      const { snapshot } = await rolldownBuild(
        [
          path.resolve(
            dirname,
            `fixtures/dts-namespace-import-equals/${input}.d.ts`,
          ),
        ],
        [dts({ dtsOnly: true })],
        { treeshake: true },
      )
      const target = ['type-shadowed', 'private-merged'].includes(input)
        ? 'Item'
        : 'Refs'
      expect(snapshot).toContain(`enum ${target}`)
      if (input === 'type-shadowed')
        expect(snapshot).not.toContain('Alias = source.Item')
      if (
        [
          'private-merged',
          'private-nested',
          'private-renamed',
          'private-nested-blocks',
          'type-export',
          'type-export-specifier',
        ].includes(input)
      )
        expect(snapshot).not.toContain('Alias = Refs.Item')
      if (input === 'index') expect(snapshot).not.toContain('Unused')
      expect(snapshot).not.toContain('Alias = ExternalRefs')
      expect(snapshot).toMatchSnapshot()
    },
  )

  test('preserves namespace qualifiers in import-equals aliases', async () => {
    /// @case A namespace aliases qualified class, interface, type, function and const exports.
    /// @expect Aliases retain the namespace qualifier required by TypeScript's import-equals grammar.
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-import-equals/values-entry.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { treeshake: true },
    )
    const ts = (await import('typescript')).default
    const temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'dts-import-equals-'),
    )
    try {
      const output = path.join(temporaryDirectory, 'bundle.d.ts')
      await writeFile(output, snapshot)
      const program = ts.createProgram([output], {
        strict: true,
        noEmit: true,
        types: [],
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
      })
      expect(
        ts
          .getPreEmitDiagnostics(program)
          .map((diagnostic) =>
            ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
          ),
      ).toEqual([])
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true })
    }
    expect(snapshot).toMatch(/import AliasClass = [\w$]+\.Klass;/)
    expect(snapshot).toMatch(/import AliasInterface = [\w$]+\.Contract;/)
    expect(snapshot).toMatch(/import AliasType = [\w$]+\.Kind;/)
    expect(snapshot).toMatch(/import AliasFunction = [\w$]+\.make;/)
    expect(snapshot).toMatch(/import AliasValue = [\w$]+\.value;/)
    expect(snapshot).toMatchSnapshot()
  })

  test('preserves ambient-module import aliases', async () => {
    /// @case An ambient module imports an enum whose name also exists at module scope.
    /// @expect An import-equals alias retains the ambient-module import binding.
    const { snapshot } = await rolldownBuild(
      [
        path.resolve(
          dirname,
          'fixtures/dts-namespace-import-equals/ambient-entry.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      { treeshake: true, external: ['pkg'] },
    )
    expect(snapshot).toContain("import { Refs } from 'pkg'")
    expect(snapshot).toContain('import Alias = Refs;')
    expect(snapshot).not.toContain('Alias = Refs$')
    expect(snapshot).toMatchSnapshot()
  })

  test('warns for CommonJS dts input syntax', async () => {
    const warnings: string[] = []

    await rolldownBuild(
      [
        path.resolve(
          dirname,
          'rollup-plugin-dts/issue-89-import-equals/index.d.ts',
        ),
      ],
      [dts({ dtsOnly: true })],
      {
        onwarn(warning) {
          warnings.push(warning.message)
        },
      },
    )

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
    const root = path.resolve(dirname, 'fixtures/cjs-dts-dep-warning')
    const warnings: string[] = []

    await rolldownBuild(
      [path.join(root, 'index.d.ts')],
      [dts({ dtsOnly: true })],
      {
        cwd: root,
        onwarn(warning) {
          warnings.push(warning.message)
        },
      },
    )

    const cjsWarning =
      warnings.find((warning) =>
        normalizePath(warning).includes('node_modules/cjs-dts-dep/index.d.ts'),
      ) ?? ''

    expect(cjsWarning).toContain('uses CommonJS dts syntax')
    expect(cjsWarning).toContain('Please mark this module as external')
  })

  test('resolves the ESM types of a dual package', async () => {
    const root = path.resolve(dirname, 'fixtures/dual-types-dep')

    const { chunks } = await rolldownBuild(
      [path.join(root, 'index.d.ts')],
      [dts({ dtsOnly: true })],
      { cwd: root },
    )
    expect(chunks[0].code).toContain("'esm'")
    expect(chunks[0].code).not.toContain("'cjs'")
  })

  test('preserves external CommonJS dts import types', async () => {
    const root = path.resolve(dirname, 'fixtures/cjs-dts-dep-external')

    const { chunks } = await rolldownBuild(
      [path.join(root, 'index.d.ts')],
      [dts({ dtsOnly: true })],
      {
        cwd: root,
        external: 'cjs-dts-dep',
        onwarn(warning) {
          expect.unreachable(warning.message)
        },
      },
    )
    expect(chunks[0].code).toContain(
      "declare const useDep: (dep: import('cjs-dts-dep')) => void",
    )
  })

  test('input object', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      { index: path.resolve(dirname, 'fixtures/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
    expect(snapshot).toMatchSnapshot()
  })

  test('.d in chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d': path.resolve(dirname, 'fixtures/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
  })

  test('full extension in chunk name', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.d.mts': path.resolve(dirname, 'fixtures/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
    )
    expect(chunks[0].fileName).toBe('index.d.mts')
  })

  test('custom entryFileNames with .d', async () => {
    const { chunks } = await rolldownBuild(
      { index: path.resolve(dirname, 'fixtures/dts-input.d.ts') },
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
      [path.resolve(dirname, 'fixtures/dts-input.d.ts')],
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].mts' },
    )
    expect(chunks[0].fileName).toBe('dts-input.d.mts')
  })

  test('custom entryFileNames function', async () => {
    const { chunks } = await rolldownBuild(
      { index: path.resolve(dirname, 'fixtures/dts-input.d.ts') },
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
      { 'index.d': path.resolve(dirname, 'fixtures/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].invalid' },
    )
    expect(chunks[0].fileName).toBe('index.d.ts')
  })

  test('invalid entryFileNames gets overridden and preserves subextension', async () => {
    const { chunks } = await rolldownBuild(
      { 'index.asdf': path.resolve(dirname, 'fixtures/dts-input.d.ts') },
      [dts({ dtsOnly: true })],
      {},
      { entryFileNames: '[name].invalid' },
    )
    expect(chunks[0].fileName).toBe('index.asdf.d.ts')
  })

  test('default chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        path.resolve(dirname, 'fixtures/dts-multi-input/input1.d.ts'),
        path.resolve(dirname, 'fixtures/dts-multi-input/input2.d.ts'),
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
        path.resolve(dirname, 'fixtures/dts-multi-input/input1.d.ts'),
        path.resolve(dirname, 'fixtures/dts-multi-input/input2.d.ts'),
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

describe('entryFileNames', () => {
  test('.mjs -> .d.mts', async () => {
    const { chunks } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/basic.ts')],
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
      [path.resolve(dirname, 'fixtures/basic.ts')],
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
      { custom: path.resolve(dirname, 'fixtures/basic.ts') },
      [dts()],
      {},
      { entryFileNames: '[name].mjs' },
    )

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames).toStrictEqual(['custom.d.mts', 'custom.mjs'])
  })

  test('preserves invalid extension', async () => {
    const { chunks } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/basic.ts')],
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
      [path.resolve(dirname, 'fixtures/same-name/index.ts')],
      [dts()],
      {},
      {
        preserveModules: true,
        entryFileNames: 'foo.d.ts',
      },
    )

    expect(chunks.every((chunk) => chunk.fileName.endsWith('.d.ts'))).toBe(true)
  })

  test('default chunk name', async () => {
    const { chunks, snapshot } = await rolldownBuild(
      [
        path.resolve(dirname, 'fixtures/alias/input1.ts'),
        path.resolve(dirname, 'fixtures/alias/input2.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: '[name].mjs',
        chunkFileNames: 'chunks/[hash].js',
      },
    )
    expect(snapshot).toMatchSnapshot()

    const chunkNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(chunkNames.toSorted()).toEqual([
      expect.stringMatching(/^chunks\/.+\.d\.ts$/),
      'input1.d.mts',
      'input2.d.mts',
    ])
  })

  test('custom chunk name', async () => {
    const { snapshot, chunks } = await rolldownBuild(
      [
        path.resolve(dirname, 'fixtures/dts-multi-input/input1.d.ts'),
        path.resolve(dirname, 'fixtures/dts-multi-input/input2.d.ts'),
      ],
      [dts({ dtsOnly: true })],
      {},
      {
        chunkFileNames: 'chunks/[hash]-[name].js',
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

  test('respects dts extension from a naming function in unbundled dts-only builds', async () => {
    const { chunks } = await rolldownBuild(
      {
        cache: path.resolve(
          dirname,
          'fixtures/dts-only-out-extension/cache.ts',
        ),
        event: path.resolve(
          dirname,
          'fixtures/dts-only-out-extension/event.ts',
        ),
      },
      [dts({ dtsOnly: true })],
      {},
      {
        preserveModules: true,
        entryFileNames: (chunk) =>
          `[name]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`,
        chunkFileNames: (chunk) =>
          `[name]-[hash]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`,
      },
    )

    expect(chunks.map((chunk) => chunk.fileName).toSorted()).toStrictEqual([
      'cache.d.ts',
      'error-shape.d.ts',
      'event.d.ts',
    ])

    for (const fileName of ['cache.d.ts', 'event.d.ts']) {
      const chunk = chunks.find((chunk) => chunk.fileName === fileName)
      expect(chunk?.type).toBe('chunk')
      if (chunk?.type === 'chunk') {
        expect(chunk.code).toContain('from "./error-shape.js"')
      }
    }
  })

  test('passes `.d` chunk names to naming functions in dts-only builds', async () => {
    const names: string[] = []
    const { chunks } = await rolldownBuild(
      {
        cache: path.resolve(
          dirname,
          'fixtures/dts-only-out-extension/cache.ts',
        ),
        event: path.resolve(
          dirname,
          'fixtures/dts-only-out-extension/event.ts',
        ),
      },
      [dts({ dtsOnly: true })],
      {},
      {
        entryFileNames: (chunk) => {
          names.push(chunk.name)
          return `[name]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`
        },
        chunkFileNames: (chunk) => {
          names.push(chunk.name)
          return `[name]-[hash]${chunk.name.endsWith('.d') ? '.d.ts' : '.mjs'}`
        },
      },
    )

    expect(names.length).toBeGreaterThan(0)
    expect(names.every((name) => name.endsWith('.d'))).toBe(true)

    const fileNames = chunks.map((chunk) => chunk.fileName).toSorted()
    expect(fileNames).toHaveLength(3)
    expect(fileNames[0]).toBe('cache.d.ts')
    expect(fileNames[1]).toMatch(/^error-shape-[\w-]+\.d\.ts$/)
    expect(fileNames[2]).toBe('event.d.ts')
  })
})

test('type-only export', async () => {
  const { snapshot } = await rolldownBuild(
    [path.resolve(dirname, 'fixtures/type-only-export/index.ts')],
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
})

test('cjs exports', async () => {
  {
    const { snapshot } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/cjs-exports.ts')],
      [],
      {},
      { format: 'cjs', exports: 'auto' },
    )
    expect(snapshot).toMatchSnapshot()
  }

  {
    const { snapshot } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/cjs-exports.ts')],
      [dts({ dtsOnly: true, cjsDefault: true })],
    )
    expect(snapshot).toMatchSnapshot()
  }

  // `export =` wins over an inline `export default`
  {
    const { snapshot } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/cjs-default-decl.ts')],
      [dts({ dtsOnly: true, cjsDefault: true })],
    )
    expect(snapshot).toContain('export = Foo;')
  }

  // `export =` is invalid once the module exports anything else
  {
    const { snapshot } = await rolldownBuild(
      [path.resolve(dirname, 'fixtures/cjs-default-mixed.ts')],
      [dts({ dtsOnly: true, cjsDefault: true })],
    )
    expect(snapshot).not.toContain('export =')
    expect(snapshot).toMatchSnapshot()
  }
})

test('declare module', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/declare-module.ts'),
    [
      dts({
        dtsOnly: true,
      }),
    ],
    { platform: 'node' },
  )
  expect(snapshot).toMatchSnapshot()
})

// `rolldownBuild` disables tree-shaking, so Rolldown includes its whole
// runtime. Without code splitting, the runtime is inlined into the chunk.
test('drops the inlined runtime import', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/declare-module.ts'),
    [dts({ dtsOnly: true })],
    { platform: 'node' },
    { codeSplitting: false },
  )
  expect(snapshot).not.toContain('node:module')
  expect(snapshot).toContain('declare module "virtual"')
})

test('keeps createRequire imported by declarations', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/runtime-create-require.d.ts'),
    [dts({ dtsOnly: true })],
    { platform: 'node' },
    { codeSplitting: false },
  )
  expect(snapshot).toContain('import { createRequire } from "node:module"')
  expect(snapshot).toContain('typeof createRequire')
})

test('should error when file import cannot be found', async () => {
  await expect(() =>
    rolldownBuild(path.resolve(dirname, 'fixtures/unresolved-import/ts.ts'), [
      dts({
        dtsOnly: true,
      }),
    ]),
  ).rejects.toThrow("Could not resolve './missing-file'")
})

test('manualChunks', async () => {
  const { snapshot, chunks } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/manual-chunk/entry.ts'),
    [dts({ dtsOnly: true })],
    {},
    {
      manualChunks(id) {
        if (id.includes('shared1')) return 'shared1-chunk.d'
      },
    },
  )
  expect(snapshot).toMatchSnapshot()
  expect(chunks).toHaveLength(2)
})

test('codeSplitting', async () => {
  const { snapshot, chunks } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/manual-chunk/entry.ts'),
    [dts({ dtsOnly: true })],
    {},
    {
      codeSplitting: {
        groups: [{ test: /shared1/, name: 'shared1-chunk.d' }],
      },
    },
  )
  expect(snapshot).toMatchSnapshot()
  expect(chunks).toHaveLength(2)
})

test('re-export from lib', async () => {
  const cwd = path.resolve(dirname, 'fixtures/re-export-lib')
  const { snapshot: onlyA } = await rolldownBuild(
    ['a.ts'],
    [dts({ dtsOnly: true })],
    { cwd },
  )
  const { snapshot: onlyB } = await rolldownBuild(
    ['b.ts'],
    [dts({ dtsOnly: true })],
    { cwd },
  )
  const { snapshot: both } = await rolldownBuild(
    ['a.ts', 'b.ts'],
    [dts({ dtsOnly: true })],
    { cwd },
  )
  expect(onlyA).toMatchSnapshot('onlyA')
  expect(onlyB).toMatchSnapshot('onlyB')
  expect(both).toMatchSnapshot('both')
})

// #354
test('namespace of a module re-exporting from lib', async () => {
  const cwd = path.resolve(dirname, 'fixtures/namespace-re-export-lib')
  const { snapshot } = await rolldownBuild(
    ['index.ts'],
    [dts({ dtsOnly: true })],
    { cwd },
  )
  expect(snapshot).toContain('declare namespace lib_d_exports')
  expect(snapshot).toMatchSnapshot()
})

test('cyclic import', async () => {
  const cwd = path.resolve(dirname, 'fixtures/cyclic-import')
  const { snapshot } = await rolldownBuild(
    ['a.ts', 'b.ts'],
    [dts({ dtsOnly: true })],
    { cwd },
  )
  expect(snapshot).toMatchSnapshot()
})

test('side effects', async () => {
  const { snapshot, chunks } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/side-effects/index.ts'),
    [
      dts({
        dtsOnly: true,
        sideEffects: true,
      }),
    ],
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
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/infer-type-param.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
  // Ensure type parameter U is not renamed to U$1
  expect(snapshot).toContain('Fn1<U = unknown>')
  expect(snapshot).not.toContain('U$1')
})

test('infer false branch', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/infer-false-branch/index.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
  expect(snapshot).toContain(
    'T extends Array<infer U> ? (T extends Array<infer U2> ? U2 : U) : ',
  )
})

// https://github.com/sxzz/rolldown-plugin-dts/issues/136
test('css.ts files', async () => {
  const root = path.resolve(dirname, 'fixtures/css-ts')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
})

// https://github.com/rolldown/tsdown/issues/170
test('real css imports are externalized', async () => {
  const root = path.resolve(dirname, 'fixtures/css-real')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
  expect(snapshot).not.toContain('.main')
})

test('scss imports are externalized', async () => {
  const root = path.resolve(dirname, 'fixtures/css-scss')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
  expect(snapshot).not.toContain('.main')
})

test('sub namespace', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/sub-namespace.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
})

test('deterministic namespace import index', async () => {
  const cwd = path.resolve(dirname, 'fixtures/import-type-multi')
  // Build multiple times to verify deterministic output
  const results: string[] = []
  for (let i = 0; i < 3; i++) {
    const { snapshot } = await rolldownBuild(
      ['a.d.ts', 'b.d.ts', 'c.d.ts'],
      [
        dts({
          dtsOnly: true,
          tsconfig: path.resolve(cwd, 'tsconfig.json'),
        }),
      ],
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
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/decorator.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
})

test('method signature', async () => {
  const root = path.resolve(dirname, 'fixtures/method-signature')
  const { snapshot } = await rolldownBuild(path.resolve(root, 'index.ts'), [
    dts({ dtsOnly: true }),
  ])
  expect(snapshot).toMatchSnapshot()
})

test('import = syntax', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/import-equals.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
})

test('declaration with export', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/export-decl.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
})

test('inline exports keep other declarations private', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/export-decl-private.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toMatchSnapshot()
})

describe('rolldown runtime chunk', () => {
  test('removed when only used by dts chunks', async () => {
    const { chunks } = await rolldownBuild(
      path.resolve(dirname, 'fixtures/runtime-dts-only/index.ts'),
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
      path.resolve(dirname, 'fixtures/runtime-js/index.ts'),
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
      path.resolve(dirname, 'fixtures/runtime-dts-only/index.ts'),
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
      path.resolve(dirname, 'fixtures/source-map/index.ts'),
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

test('file doc comment before an import', async () => {
  const { snapshot } = await rolldownBuild(
    path.resolve(dirname, 'fixtures/file-doc-comment/index.ts'),
    [dts({ dtsOnly: true })],
  )
  expect(snapshot).toContain('Docs for this entry point.')
  // only the entry's own comment, not those of the modules it inlines
  expect(snapshot).not.toContain('Docs for an inlined module.')
  expect(snapshot).toMatchSnapshot()
})

test('file doc comment removed before a rebuild', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dts-file-doc-comment-'))
  try {
    await cp(path.resolve(dirname, 'fixtures/file-doc-comment'), dir, {
      recursive: true,
    })
    const input = path.join(dir, 'index.ts')
    // reusing the plugins mimics a watch rebuild, which transforms again
    const plugins = [dts({ dtsOnly: true })]

    const first = await rolldownBuild(input, plugins)
    expect(first.snapshot).toContain('Docs for this entry point.')

    const code = await readFile(input, 'utf8')
    await writeFile(input, code.replace(/^\/\*\*[\s\S]*?\*\/\n/, ''))
    const second = await rolldownBuild(input, plugins)
    expect(second.snapshot).not.toContain('Docs for this entry point.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('release the previous build state on rebuild', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dts-rebuild-'))
  try {
    const input = path.join(dir, 'index.ts')
    await writeFile(input, 'export interface A { a: string }')

    // reusing the plugins mimics a watch rebuild
    let reuse = false
    let cached: TransformResult
    const plugins = dts({ dtsOnly: true }).map((plugin): Plugin => {
      if (plugin.name !== 'rolldown-plugin-dts:fake-js') return plugin
      const transform = plugin.transform as Extract<
        Plugin['transform'],
        { handler: unknown }
      >
      return {
        ...plugin,
        transform: {
          ...transform,
          async handler(...args) {
            if (reuse) return cached
            return (cached = await transform.handler.apply(this, args))
          },
        },
      }
    })

    const first = await rolldownBuild(input, plugins)
    expect(first.snapshot).toContain('interface A')

    // The output of the previous transform refers to the declarations it
    // stored, which no longer exist.
    reuse = true
    await expect(rolldownBuild(input, plugins)).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
