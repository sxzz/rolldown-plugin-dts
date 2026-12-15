/// <reference lib="esnext.array" />

import { glob } from 'node:fs/promises'
import path from 'node:path'
import { testFixtures } from '@sxzz/test-utils'
import { expect } from 'vitest'
import { dts } from '../src/index.ts'
import { rolldownBuild, takeWarnings } from './utils.ts'

await testFixtures(
  'tests/rollup-plugin-dts/**/{index,main-a}.d.ts',
  async (args, id) => {
    const dirname = path.dirname(id)

    let entries = [id]
    if (id.endsWith('main-a.d.ts')) {
      entries = (
        await Array.fromAsync(
          glob('main-*.d.ts', { cwd: dirname, withFileTypes: true }),
        )
      ).map((dirent) => path.resolve(dirname, dirent.name))
    }

    let error: any
    const snapshot = await rolldownBuild(
      entries,
      [
        dts({
          tsconfig: false,
          dtsOnly: true,
          sourcemap: false,
        }),
      ],
      {
        treeshake: true,
        external: ['typescript', 'rollup'],
      },
    )
      .then(({ snapshot }) => snapshot)
      .catch((_error) => ((error = _error), undefined))

    if (id.includes('issue-89-import-equals')) {
      const warnings = takeWarnings()
      expect(warnings).toHaveLength(2)
      expect(warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('index.d.ts uses CommonJS dts syntax'),
          expect.stringContaining('bar.d.ts uses CommonJS dts syntax'),
        ]),
      )
    }

    if (id.includes('error')) {
      return expect(error).toBeTruthy()
    }

    if (error) throw error
    await expect(snapshot).toMatchFileSnapshot(
      path.resolve(dirname, 'snapshot.d.ts'),
    )
  },
  { snapshot: false },
)
