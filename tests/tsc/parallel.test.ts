import { spawn } from 'node:child_process'
import { once } from 'node:events'
import process from 'node:process'
import { describe, expect, test } from 'vitest'
import { buildDts, fixture } from '../utils.ts'

describe('tsc', () => {
  test('parallel', async () => {
    const { snapshot } = await buildDts(
      fixture('fake-js/declarations/basic.ts'),
      { generator: 'tsc', tsc: { parallel: true } },
    )
    expect(snapshot).toContain('export declare const foo: number;')
  })

  test('parallel with pending read on piped stdin', async () => {
    const child = spawn(
      process.execPath,
      [fixture('tsc/parallel/stdin/build.ts')],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
    const timer = setTimeout(() => child.kill(), 20_000)
    const [code] = await once(child, 'exit')
    clearTimeout(timer)
    expect(code).toBe(0)
  }, 30_000)
})
