// A module reading its own namespace object still needs the `__exportAll`
// runtime helper under `preserveModules`, unlike cross-module namespaces.
import * as self from './index'

export const keys: string[] = Object.keys(self)
