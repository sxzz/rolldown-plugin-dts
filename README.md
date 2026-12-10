# rolldown-plugin-dts

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![Unit Test][unit-test-src]][unit-test-href]

A Rolldown plugin that generates and bundles TypeScript declaration files.

## Install

Requires Rolldown 1.2.0 or later and Node.js
`^22.18.0 || ^24.11.0 || >=26.0.0`.

```bash
npm i -D rolldown-plugin-dts
```

Install the compiler required by your generator:

```bash
npm i -D typescript@^6          # tsc
npm i -D typescript@7.1.0-beta  # tsgo API
npm i -D tsrs                   # tsrs API
```

Oxc is provided by Rolldown and needs no additional dependency.

## Usage

```ts
// rolldown.config.ts
import { defineConfig } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'

export default defineConfig({
  input: 'src/index.ts',
  plugins: [dts()],
  output: {
    dir: 'dist',
    format: 'es',
  },
})
```

See [rolldown.config.ts](./rolldown.config.ts) for the project's own setup.

### Declaration-only builds

With `dtsOnly: true`, each entry resolves to its declaration and the build emits
no JavaScript. Entries may be source files, existing `.d.ts` files, or both:

```ts
export default defineConfig({
  input: ['src/index.ts', 'types/globals.d.ts'],
  plugins: [dts({ dtsOnly: true })],
  output: { dir: 'dist' },
})
```

### Unbundled declarations

With `bundle: false`, declarations are emitted directly per module without
running the declaration-bundling pipeline. This is intended for unbundled builds
(`output.preserveModules: true`), especially projects with many files:

```ts
export default defineConfig({
  input: 'src/index.ts',
  plugins: [dts({ bundle: false, generator: 'oxc' })],
  output: {
    dir: 'dist',
    format: 'es',
    preserveModules: true,
    preserveModulesRoot: 'src',
  },
})
```

- Relative specifiers and `tsconfig` `paths` aliases are rewritten to match the
  emitted output extensions (e.g. `.mjs` / `.cjs` / `.js`).
- Local type-only modules referenced by emitted declarations are emitted
  alongside them.
- `cjsDefault` and `sideEffects` only apply when `bundle` is `true`.

## Generators

| Generator | Use it for                                                       | Requirement                                 |
| --------- | ---------------------------------------------------------------- | ------------------------------------------- |
| `tsc`     | Full TypeScript compatibility                                    | TypeScript 5.x or 6.x                       |
| `oxc`     | Fast generation for isolated declarations                        | Code compatible with `isolatedDeclarations` |
| `tsgo`    | TypeScript Go's asynchronous declaration emit API                | TypeScript 7.1 or later                     |
| `tsrs`    | [tsrs](https://github.com/oxc-project/tsrs), highly experimental | Latest `tsrs` release                       |

When `generator` is omitted, the plugin selects:

1. `oxc` when `compilerOptions.isolatedDeclarations` is enabled.
2. `tsgo` when `typescript` exposes `Program.prototype.getDeclarationEmit`, or
   when TypeScript 7.0 is installed (deprecated, see below).
3. `tsc` otherwise.

Automatic selection only inspects `typescript` and never selects `tsrs`.
Selecting `tsgo` explicitly requires TypeScript 7.1 or later, or the
deprecated TypeScript 7.0 backend below.

> [!WARNING]
> With TypeScript 7.0, `tsgo` falls back to running the `tsgo` CLI. This backend
> is deprecated and will be removed in the next minor; upgrade to TypeScript
> 7.1 or later. It does not support custom languages, and among the `tsgo.*`
> options only `tsgo.path` (the executable to run) applies.

`generator` also accepts an object implementing the exported `Generator`
interface.

```ts
dts({
  generator: 'oxc',
})
```

## Options

### General

| Option            | Description                                                                                                          | Default                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `generator`       | Built-in generator name or a custom `Generator` implementation.                                                      | Inferred                |
| `tsc`             | Options for the built-in `tsc` generator.                                                                            | `{}`                    |
| `entry`           | Glob or globs filtering which Rolldown entries emit declarations. Supports `!` negation and paths relative to `cwd`. | All Rolldown entries    |
| `cwd`             | Base directory for config discovery, globs, and relative paths.                                                      | `process.cwd()`         |
| `bundle`          | Bundle declarations through Rolldown. Set to `false` to emit declarations directly per module without bundling.      | `true`                  |
| `dtsOnly`         | Build declarations only. See [Declaration-only builds](#declaration-only-builds).                                    | `false`                 |
| `tsconfig`        | Config path; `true` discovers one and `false` disables loading.                                                      | Nearest `tsconfig.json` |
| `tsconfigRaw`     | Raw config values merged over the loaded config.                                                                     | `{}`                    |
| `compilerOptions` | Compiler options merged over the loaded config.                                                                      | `{}`                    |
| `sourcemap`       | Emit `.d.ts.map` files.                                                                                              | `declarationMap`        |
| `resolver`        | Resolve declaration imports with `oxc` or `tsc`.                                                                     | `oxc`                   |
| `cjsDefault`      | Convert a single default export to `export =`.                                                                       | `false`                 |
| `sideEffects`     | Mark declaration modules as having side effects.                                                                     | `false`                 |
| `typecheck`       | Fail the build on type errors, including declaration emit errors. Not supported by `oxc`.                            | `false`                 |
| `logger`          | Logger implementing `info`, `warn`, and `error`.                                                                     | `console`               |

`tsc.*`, `oxc.*`, `tsgo.*`, and `tsrs.*` apply only to their respective
generators.

Without `typecheck`, declarations are emitted whenever TypeScript produces
them, even if it reports errors. For example, a type that cannot be
serialized becomes `any`. Enable `typecheck` to fail the build on such errors.

`entry` filters Rolldown entries. It never adds declarations for files that
are not entries. For example, to skip declarations for icon entries:

```ts
dts({
  entry: ['src/**/*.ts', '!src/icons/**'],
})
```

`entry` cannot be combined with `dtsOnly`. In a declaration-only build, list the
files in Rolldown `input` instead.

`cjsDefault` only changes the emitted export syntax. It does not enable
CommonJS-style declaration input.

### TypeScript (`tsc`)

| Option            | Description                                                   | Default                                  |
| ----------------- | ------------------------------------------------------------- | ---------------------------------------- |
| `tsc.build`       | Use TypeScript build mode and follow project references.      | `false`                                  |
| `tsc.incremental` | Persist build outputs, including `.tsbuildinfo`, to disk.     | Enabled by the matching tsconfig options |
| `tsc.parallel`    | Run `tsc` or `vue-tsc` in a separate process.                 | `false`                                  |
| `tsc.eager`       | Load every file listed by `tsconfig.json`.                    | `false`                                  |
| `tsc.newContext`  | Use an isolated compiler cache instead of the shared context. | `false`                                  |
| `tsc.vue`         | Register the built-in Vue integration using `vue-tsc`.        | `false`                                  |
| `emitJs`          | Generate declarations for JavaScript files with JSDoc types.  | `allowJs` or `checkJs`                   |

Top-level `build`, `incremental`, `parallel`, `eager`, `newContext`, and `vue` are
deprecated. Use `tsc.*` instead.

`tsc.incremental` applies to build mode. When disabled, build outputs stay in
memory.

To invalidate a file in the shared compiler cache:

```ts
import {
  globalContext,
  invalidateContextFile,
} from 'rolldown-plugin-dts/tsc-context'

invalidateContextFile(globalContext, 'src/foo.ts')
```

### Custom languages

`customLanguages` registers non-standard source files such as Vue or Astro.
Volar integrations must provide both `volarTypeScript` and
`createVolarPlugins`; they require the `tsc` generator. `tsc.vue: true` is the
preconfigured Vue shortcut.

This API is experimental and may change.

### Oxc

Oxc generates declarations from each source file independently. Your code must
be compatible with `isolatedDeclarations`, including explicit type annotations
where required for exported declarations.

| Option              | Description                                                                                  | Default                          |
| ------------------- | -------------------------------------------------------------------------------------------- | -------------------------------- |
| `oxc.stripInternal` | Omit declarations marked with `/** @internal */`.                                            | `compilerOptions.stripInternal`  |
| `sourcemap`         | Generate `.d.ts.map` files so editors can navigate from declarations to the original source. | `compilerOptions.declarationMap` |

```ts
dts({
  generator: 'oxc',
  sourcemap: true,
  oxc: {
    stripInternal: true,
  },
})
```

### TypeScript Go

Experimental. Requires `typescript@7.1.0-beta` or a compatible version and a
`tsconfig.json`.

| Option                 | Description                                                  | Default                             |
| ---------------------- | ------------------------------------------------------------ | ----------------------------------- |
| `tsgo.moduleUrl`       | File URL of the TypeScript package that provides the Go API. | `import.meta.resolve('typescript')` |
| `tsgo.path`            | Custom API server executable, passed as `tsserverPath`.      | Provided by the selected package    |
| `tsgo.runExternalCode` | Allow execution of content mappers configured in tsconfig.   | `false`                             |
| `tsgo.vfs`             | Supply transformed source code through a virtual filesystem. | `false`                             |

- The plugin's current `tsgo` implementation reads compiler settings from the
  config file; `tsconfigRaw` and `compilerOptions` do not override them.
- Declaration maps require `compilerOptions.declarationMap: true` in the config
  file; setting only the plugin's `sourcemap: true` produces a warning.
- With `tsgo.vfs: true`, source transforms must run before the dts transform hook.
  Non-Volar custom languages also require a `toTsFilename` mapping.
  Volar integrations, including `tsc.vue`, require `tsc`.

```ts
dts({
  generator: 'tsgo',
  tsgo: {
    moduleUrl: import.meta.resolve('typescript'),
    vfs: true,
  },
})
```

#### Content mappers

Configure `contentMappers` in your tsconfig and enable `tsgo.runExternalCode`:

```ts
dts({
  generator: 'tsgo',
  tsgo: { runExternalCode: true },
})
```

Extensions declared by content mappers (including inherited tsconfig settings)
are recognized automatically; `customLanguages` is not needed. Content mappers
read files from disk and cannot be combined with `tsgo.vfs`. If you also emit
JavaScript, use your framework's Rolldown plugin to transform these source files.

### tsrs

Highly experimental; only the latest `tsrs` release is supported. Accepts the
same options as TypeScript Go under `tsrs.*` (`moduleUrl` defaults to
`import.meta.resolve('tsrs')`).

## Vite

Exclude generated declarations from Oxc transformation. Because `oxc.exclude`
replaces Vite's default exclusions, keep JavaScript files excluded as well:

```ts
// vite.config.ts
import { defineConfig } from 'vite'

export default defineConfig({
  oxc: {
    exclude: [/\.js$/, /\.d\.[cm]?ts$/],
  },
})
```

## Code splitting

Declaration chunk names must end in `.d`:

```ts
export default {
  codeSplitting: {
    groups: [
      { test: /foo.*\.d\.[cm]?ts$/, name: 'shared.d' },
      { test: /foo/, name: 'shared' },
    ],
  },
}
```

## Limitations

Declaration bundling requires an ESM Rolldown output. The `cjs` output format is
not supported. For CommonJS packages, build the JavaScript output separately
and use `dtsOnly` for a second declaration-only build.

The following declaration input cannot be bundled:

- CommonJS export assignments such as `export = value`.
- CommonJS import aliases such as `import value = require('package')`.
- Script-style ambient declarations, such as `declare module 'package' { ... }`
  or unexported top-level `declare` statements. Bundled declaration chunks are
  always modules, which would change the meaning of these declarations.

Mark dependencies that use unsupported declaration syntax as external.

## Credits

Inspired by
[rollup-plugin-dts](https://github.com/Swatinem/rollup-plugin-dts), with an
independent implementation. Its MIT-licensed test suite is used with
permission.

## Sponsors

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/sxzz/sponsors/sponsors.svg">
    <img src='https://cdn.jsdelivr.net/gh/sxzz/sponsors/sponsors.svg'/>
  </a>
</p>

## License

[MIT](./LICENSE) License © 2025-PRESENT [Kevin Deng](https://github.com/sxzz)

<!-- Badges -->

[npm-version-src]: https://img.shields.io/npm/v/rolldown-plugin-dts.svg
[npm-version-href]: https://npmjs.com/package/rolldown-plugin-dts
[npm-downloads-src]: https://img.shields.io/npm/dm/rolldown-plugin-dts
[npm-downloads-href]: https://www.npmcharts.com/compare/rolldown-plugin-dts?interval=30
[unit-test-src]: https://github.com/sxzz/rolldown-plugin-dts/actions/workflows/unit-test.yml/badge.svg
[unit-test-href]: https://github.com/sxzz/rolldown-plugin-dts/actions/workflows/unit-test.yml
