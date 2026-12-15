import type { Foo } from './foo'
import type { Foo as Other } from './other'

declare module './foo.js' {
  interface Foo {
    a: string
  }
}

declare module './other.js' {
  interface Foo {
    a: string
  }
}

export declare function a(foo: Foo, other: Other): void
