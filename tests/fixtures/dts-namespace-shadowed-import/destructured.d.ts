import type { handler as onResponse } from './handler.js'

export declare namespace A {
  namespace B {
    const [handler]: [number]
    const callback: typeof onResponse
  }
}
