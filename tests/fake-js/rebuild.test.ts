import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { copyFixture, fixture, rolldownBuild, writeFixtures } from '../utils.ts'
import type { Plugin, TransformResult } from 'rolldown'

test('file doc comment removed before a rebuild', async () => {
  const dir = await copyFixture(
    fixture('fake-js/declarations/file-doc-comment'),
  )
  const input = path.join(dir, 'index.ts')
  // reusing the plugins mimics a watch rebuild, which transforms again
  const plugins = [dts({ dtsOnly: true })]

  const first = await rolldownBuild(input, plugins)
  expect(first.snapshot).toContain('Docs for this entry point.')

  const code = await readFile(input, 'utf8')
  await writeFile(input, code.replace(/^\/\*\*[\s\S]*?\*\/\n/, ''))
  const second = await rolldownBuild(input, plugins)
  expect(second.snapshot).not.toContain('Docs for this entry point.')
})

test('release the previous build state on rebuild', async () => {
  const dir = await writeFixtures({
    'index.ts': 'export interface A { a: string }',
  })
  const input = path.join(dir, 'index.ts')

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
})
