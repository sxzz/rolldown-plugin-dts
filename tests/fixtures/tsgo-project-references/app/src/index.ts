import type { Item } from '@fixture/model'

export interface Wrapper<T> {
  readonly item: Item
  /** @internal */
  readonly internal: boolean
  readonly value: T
}
