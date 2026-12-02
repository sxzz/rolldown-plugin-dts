export declare function make<T>(value: T): T
export declare namespace api {
  type Concrete = typeof import('./generic.js').make<string>
  type Local<T> = typeof import('./generic.js').make<T>
  function make<T>(value: T): unknown
}
