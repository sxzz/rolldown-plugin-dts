import type { Foo as One } from './one'
import type { Foo as Two } from './two'

declare module './one.js' {
  interface Foo {
    a: string
  }
}

declare module './two.js' {
  interface Foo {
    a: number
  }
}

export declare function a(one: One, two: Two): void
