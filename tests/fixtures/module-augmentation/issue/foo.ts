export interface Foo {
  foo: string
}

export function createFoo(): Foo {
  return { foo: '' } as Foo
}
