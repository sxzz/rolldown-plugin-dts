declare module './foo.js' {
  interface Foo {
    bar: string
  }
}

declare module './foo.js' {
  interface Hidden {
    bar: string
  }
}

declare module './unused.js' {
  interface Unused {
    bar: string
  }
}

declare module 'unknown-pkg' {
  interface Unknown {
    bar: string
  }
}

declare module './missing.js' {
  interface Missing {
    bar: string
  }
}

export { type Foo as Renamed, useHidden } from './foo'
