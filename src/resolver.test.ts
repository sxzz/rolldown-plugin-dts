import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fixture } from '../tests/utils.ts'
import { createDtsResolvePlugin } from './resolver.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

test('resolved source files keep `/` separators', async () => {
  // Emulate Windows' `path.normalize`, which rewrites `/` to `\`.
  vi.spyOn(path, 'normalize').mockImplementation(path.win32.normalize)

  const root = fixture('resolver/separators').replaceAll('\\', '/')
  const plugin = createDtsResolvePlugin({
    cwd: root,
    tsconfig: false,
    tsconfigRaw: {},
    resolver: 'oxc',
    sideEffects: false,
    languageContext: { isCustomLanguageFile: () => false },
    emitJs: false,
  } as unknown as Parameters<typeof createDtsResolvePlugin>[0])

  const source = `${root}/variables.ts`
  const loaded: string[] = []
  const context = {
    resolve: () => Promise.resolve({ id: source, external: false }),
    load: ({ id }: { id: string }) => {
      loaded.push(id)
      return Promise.resolve()
    },
  }
  const { handler } = plugin.resolveId as unknown as {
    handler: (
      this: typeof context,
      id: string,
      importer: string,
      options: object,
    ) => Promise<{ id: string }>
  }

  const result = await handler.call(
    context,
    './variables',
    `${root}/consumer.d.ts`,
    {},
  )

  // Rolldown module ids use `/`, even on Windows. A `\` id would register the
  // same file twice and emit a duplicate declaration file.
  expect(loaded).toEqual([source])
  expect(result.id).toBe(`${root}/variables.d.ts`)
})
