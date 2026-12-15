import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { dts, type Options } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'
import type { Plugin } from 'rolldown'

const root: string = fixture('generator/typecheck/basic')
const entry: string = path.join(root, 'index.ts')
const tsconfig: string = path.join(root, 'tsconfig.json')

const config = (name: string): string => path.join(root, `${name}.json`)
const tsgo: { moduleUrl: string } = {
  moduleUrl: import.meta.resolve('typescript-next'),
}
const tsrs: { moduleUrl: string } = {
  moduleUrl: import.meta.resolve('tsrs'),
}

const RE_TYPE_ERROR = /error\.ts.*TS2322/s

/**
 * Defines the type-checking tests every generator has to pass. Each case
 * builds its options from a config name, so the `noCheck` variant of the
 * config can be tested too.
 */
function describeTypecheck(
  name: string,
  options: (name: string) => Options,
): void {
  describe(name, () => {
    test('ignores type errors by default', async () => {
      const { snapshot } = await rolldownBuild(entry, [
        dts({ ...options('tsconfig'), dtsOnly: true }),
      ])
      expect(snapshot).toContain('declare const value: number')
    })

    test('fails on type errors with `typecheck`', async () => {
      await expect(
        rolldownBuild(entry, [
          dts({ ...options('tsconfig'), dtsOnly: true, typecheck: true }),
        ]),
      ).rejects.toThrow(RE_TYPE_ERROR)
    })

    // tsc overrides `noCheck` in memory; the native API reads the config as is.
    const native = name.startsWith('tsgo') || name.startsWith('tsrs')
    test(`${native ? 'rejects' : 'overrides'} a tsconfig \`noCheck\` with \`typecheck\``, async () => {
      await expect(
        rolldownBuild(entry, [
          dts({
            ...options('tsconfig.nocheck'),
            dtsOnly: true,
            typecheck: true,
          }),
        ]),
      ).rejects.toThrow(
        native
          ? 'The `typecheck` option conflicts with `noCheck`'
          : RE_TYPE_ERROR,
      )
    })
  })
}

// Loads every file of the tsconfig, not only the ones reached from the entry.
const eager: Options = {
  generator: 'tsc',
  tsc: { eager: true, newContext: true },
}

describeTypecheck('tsc', (name) => ({
  generator: 'tsc',
  tsconfig: config(name),
  // The shared context would reuse programs of other tests.
  tsc: { newContext: true },
}))

describeTypecheck('tsc parallel', (name) => ({
  generator: 'tsc',
  tsconfig: config(name),
  tsc: { parallel: true },
}))

describeTypecheck('tsc build', (name) => ({
  generator: 'tsc',
  tsconfig: config(name.replace('tsconfig', 'tsconfig.build')),
  tsc: { build: true },
}))

test('tsc eager type-checks the whole program', async () => {
  await expect(
    rolldownBuild(entry, [
      dts({
        ...eager,
        tsconfig: config('tsconfig.program'),
        dtsOnly: true,
        typecheck: true,
      }),
    ]),
  ).rejects.toThrow(/unused\.ts.*TS2322/s)
})

test('tsc eager reports declaration errors', async () => {
  const root = fixture('generator/typecheck/declaration')
  // The error is in a file of the program that emits no declaration.
  await expect(
    rolldownBuild(path.join(root, 'entry.ts'), [
      dts({
        ...eager,
        tsconfig: path.join(root, 'tsconfig.program.json'),
        dtsOnly: true,
        typecheck: true,
      }),
    ]),
  ).rejects.toThrow('TS4094')
})

test('tsc does not reuse a cached `noCheck` program with `typecheck`', async () => {
  // A copy keeps the shared context free of programs from other tests.
  const dir = await mkdtemp(path.join(tmpdir(), 'rolldown-plugin-dts-'))
  try {
    await cp(root, dir, { recursive: true })
    const build = (typecheck: boolean) =>
      rolldownBuild(path.join(dir, 'index.ts'), [
        dts({
          generator: 'tsc',
          tsconfig: path.join(dir, 'tsconfig.nocheck.json'),
          dtsOnly: true,
          typecheck,
        }),
      ])
    await build(false)
    await expect(build(true)).rejects.toThrow('TS2322')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('tsc reports type errors of a cached program again', async () => {
  // A copy keeps the shared context free of programs from other tests.
  const dir = await mkdtemp(path.join(tmpdir(), 'rolldown-plugin-dts-'))
  try {
    await cp(root, dir, { recursive: true })
    const build = () =>
      rolldownBuild(path.join(dir, 'index.ts'), [
        dts({
          generator: 'tsc',
          tsconfig: path.join(dir, 'tsconfig.json'),
          dtsOnly: true,
          typecheck: true,
        }),
      ])
    await expect(build()).rejects.toThrow('TS2322')
    await expect(build()).rejects.toThrow('TS2322')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test.each([false, true])(
  'tsc build with `typecheck: %s`',
  async (typecheck) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'rolldown-plugin-dts-'))
    try {
      await cp(root, dir, { recursive: true })
      await writeFile(
        path.join(dir, 'tsconfig.build.json'),
        JSON.stringify({
          extends: './tsconfig.json',
          compilerOptions: { incremental: true, outDir: 'dist' },
          include: ['*.ts'],
        }),
      )
      const build = rolldownBuild(path.join(dir, 'index.ts'), [
        dts({
          generator: 'tsc',
          tsconfig: path.join(dir, 'tsconfig.build.json'),
          tsc: { build: true, newContext: true },
          dtsOnly: true,
          typecheck,
        }),
      ])
      if (typecheck) {
        await expect(build).rejects.toThrow('TS2322')
      } else {
        await build
      }

      // `noCheck` leaves type checking pending for the next build.
      const buildInfo = await readFile(
        path.join(dir, 'dist/tsconfig.build.tsbuildinfo'),
        'utf8',
      )
      expect(buildInfo.includes('"checkPending":true')).toBe(!typecheck)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

describeTypecheck('tsgo', (name) => ({
  generator: 'tsgo',
  tsconfig: config(name),
  tsgo,
}))

describeTypecheck('tsgo vfs', (name) => ({
  generator: 'tsgo',
  tsconfig: config(name),
  tsgo: { ...tsgo, vfs: true },
}))

describeTypecheck('tsrs', (name) => ({
  generator: 'tsrs',
  tsconfig: config(name),
  tsrs,
}))

describeTypecheck('tsrs vfs', (name) => ({
  generator: 'tsrs',
  tsconfig: config(name),
  tsrs: { ...tsrs, vfs: true },
}))

test.each<[string, Options]>([
  ['tsgo', { generator: 'tsgo', tsgo }],
  ['tsrs', { generator: 'tsrs', tsrs }],
])('%s type-checks the whole program', async (_, options) => {
  await expect(
    rolldownBuild(entry, [
      dts({
        ...options,
        tsconfig: config('tsconfig.program'),
        dtsOnly: true,
        typecheck: true,
      }),
    ]),
  ).rejects.toThrow(/unused\.ts.*TS2322/s)
})

test.each<[string, Options]>([
  ['tsgo', { generator: 'tsgo', tsgo }],
  ['tsrs', { generator: 'tsrs', tsrs }],
])('%s reports declaration errors', async (_, options) => {
  const root = fixture('generator/typecheck/declaration')
  // The error is in a file of the program that emits no declaration.
  await expect(
    rolldownBuild(path.join(root, 'entry.ts'), [
      dts({
        ...options,
        tsconfig: path.join(root, 'tsconfig.program.json'),
        dtsOnly: true,
        typecheck: true,
      }),
    ]),
  ).rejects.toThrow('TS4094')
})

test.each([
  ['tsgo', tsgo],
  ['tsrs', tsrs],
] as const)(
  '%s VFS type-checks transformed sources',
  async (compiler, native) => {
    // Fixes the type error of a module that is not an entry.
    const fix: Plugin = {
      name: 'fix-type-error',
      transform: {
        order: 'pre',
        filter: { id: /error\.ts$/ },
        handler: (code) => code.replace("'not a number'", '0'),
      },
    }
    const build = (vfs: boolean) =>
      rolldownBuild(entry, [
        fix,
        dts({
          generator: compiler,
          tsconfig,
          [compiler]: { ...native, vfs },
          dtsOnly: true,
          typecheck: true,
        }),
      ])
    await expect(build(false)).rejects.toThrow('TS2322')
    await build(true)
  },
)
