import path from 'node:path'
import { expect, test } from 'vitest'
import { dts, type Generator } from '../src/index.ts'
import { fixture, rolldownBuild } from './utils.ts'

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

  const { snapshot } = await rolldownBuild(fixture('common/basic.ts'), [
    dts({ generator, tsconfig: false, dtsOnly: true }),
  ])

  expect(snapshot).toContain('declare const custom: true')
  expect(calls).toStrictEqual([
    'init',
    'addFile:basic.ts',
    'emit:basic.ts',
    'dispose',
  ])
})

test('isolated declaration error', async () => {
  const error = await rolldownBuild(
    fixture('generator/isolated-decl-error.ts'),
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
