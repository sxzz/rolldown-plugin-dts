import * as Refs from './dep.js'
export declare namespace N {
  namespace Inner {
    enum Refs {
      Local = 2,
    }
  }
  export { Inner as Other }
}
export declare namespace N.Inner {
  export import Alias = Refs.Item
}
