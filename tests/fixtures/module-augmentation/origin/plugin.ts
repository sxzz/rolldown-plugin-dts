import type { Options } from './shared'

declare module './shared.js' {
  interface Options {
    plugin: boolean
  }
}

export declare function plugin(options: Options): void
