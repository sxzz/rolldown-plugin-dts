import path from 'node:path'
import { expect, test } from 'vitest'
import { dts, type Options } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'
import {
  config,
  describeTypecheck,
  entry,
  tsconfig,
  tsgo,
  tsrs,
} from './shared.ts'
import type { Plugin } from 'rolldown'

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
  const root = fixture('typecheck/declaration')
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
