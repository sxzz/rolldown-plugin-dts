declare module 'aug-pkg/vanilla' {
  interface StoreMutators<S, A> {
    extra: S
  }
}

export { createStore, type StoreMutators } from 'aug-pkg/vanilla'
