import type { Options } from '../index'

declare module '../types.js' {
  interface Options {
    a?: boolean
  }
}

export function pluginA(options: Options): Options {
  return options
}
