import type { Options } from '../index'

declare module '../index.js' {
  interface Options {
    b?: boolean
  }
}

export function pluginB(options: Options): Options {
  return options
}
