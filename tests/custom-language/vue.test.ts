import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { dts } from '../../src/index.ts'
import { fixture, rolldownBuild } from '../utils.ts'

const external = ['vue', /^@vue/]

describe('volar', () => {
  describe('vue', () => {
    test('vue-sfc w/ ts-compiler', async () => {
      const root = fixture('custom-language/vue-sfc')
      const { snapshot } = await rolldownBuild(
        path.resolve(root, 'main.ts'),
        [
          dts({
            dtsOnly: true,
            tsc: { vue: true },
            compilerOptions: {
              isolatedDeclarations: false,
            },
          }),
        ],
        { external },
      )
      expect(snapshot).toMatchSnapshot()
    })

    test('vue-sfc w/ parallel ts-compiler', async () => {
      const root = fixture('custom-language/vue-sfc')
      const { snapshot } = await rolldownBuild(
        path.resolve(root, 'main.ts'),
        [
          dts({
            dtsOnly: true,
            tsc: {
              vue: { vueCompilerOptions: { fallthroughAttributes: false } },
              parallel: true,
            },
            compilerOptions: {
              isolatedDeclarations: false,
            },
          }),
        ],
        { external },
      )
      expect(snapshot).toMatchSnapshot()
    })

    test('vue-sfc w/ ts-compiler w/ vueCompilerOptions in tsconfig', async () => {
      const root = fixture('custom-language/vue-sfc-fallthrough')
      const { snapshot } = await rolldownBuild(
        path.resolve(root, 'main.ts'),
        [
          dts({
            tsconfig: path.resolve(root, 'tsconfig.json'),
            dtsOnly: true,
            tsc: { vue: true },
          }),
        ],
        { external },
      )
      expect(snapshot).toMatchSnapshot()
    })

    test('vue-sfc via `paths` alias in a custom tsconfig', async () => {
      const root = fixture('custom-language/vue-sfc-paths')
      const { snapshot } = await rolldownBuild(
        path.resolve(root, 'main.ts'),
        [
          dts({
            tsconfig: path.resolve(root, 'tsconfig.build.json'),
            dtsOnly: true,
            vue: true,
          }),
        ],
        { external, tsconfig: path.resolve(root, 'tsconfig.build.json') },
      )
      expect(
        'The top-level `vue` option is deprecated. Use `tsc.vue` instead.',
      ).toHaveBeenWarned()
      expect(snapshot).not.toContain('@/App.vue')
      expect(snapshot).toContain('DefineComponent')
      expect(snapshot).toMatchSnapshot()
    })

    test('vue-sfc as entries w/o ts importer', async () => {
      const root = fixture('custom-language/vue-sfc-entries')
      const { snapshot } = await rolldownBuild(
        [path.resolve(root, 'Foo.vue'), path.resolve(root, 'Bar.vue')],
        [
          dts({
            dtsOnly: true,
            tsc: { vue: true },
            compilerOptions: {
              isolatedDeclarations: false,
            },
          }),
        ],
        { external },
      )
      expect(snapshot).toMatchSnapshot()
    })
  })
})
