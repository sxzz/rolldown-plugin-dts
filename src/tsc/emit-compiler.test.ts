import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { fixture } from '../../tests/utils.ts'
import { LanguageContext } from '../custom-language.ts'
import { requireTSApi } from '../utils/require.ts'
import { createContext } from './context.ts'
import { tscEmitCompiler } from './emit-compiler.ts'

test.each([false, true])('expand tsconfig globs (eager: %s)', (eager) => {
  const cwd = fixture('tsc/emit/multi-entry')
  const id = path.join(cwd, 'entry2.ts')
  const context = createContext()
  const readDirectory = vi.spyOn(requireTSApi().sys, 'readDirectory')
  try {
    const result = tscEmitCompiler({
      cwd,
      id,
      context,
      entries: eager ? undefined : [id],
      tsconfigRaw: {
        include: ['*.ts'],
        compilerOptions: { lib: ['es5'], types: [] },
      },
      languageContext: new LanguageContext([]),
      build: false,
      incremental: false,
      sourcemap: false,
    })
    expect(result.code).toContain('interface Unused')
    const scanned = readDirectory.mock.calls.some(
      ([dir]) => path.resolve(dir) === cwd,
    )
    expect(scanned).toBe(eager)
    const roots = context.programs[0].getRootFileNames()
    expect(roots.map((file) => path.basename(file)).toSorted()).toEqual(
      eager ? ['entry1.ts', 'entry2.ts', 'mod.ts'] : ['entry2.ts'],
    )
  } finally {
    readDirectory.mockRestore()
  }
})
