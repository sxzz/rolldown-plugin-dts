import type { Shared } from './shared'

declare module './shared.js' {
  interface Shared {
    a: string
  }
}

export declare function a(): Shared
