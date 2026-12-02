import * as Refs from './dep.js'
export declare namespace N {
  namespace Inner {
    enum Refs {
      Local = 2,
    }
  }
  export {}
}
export declare namespace N {
  namespace Inner {
    export import Alias = Refs.Item
  }
  export { Inner }
}
