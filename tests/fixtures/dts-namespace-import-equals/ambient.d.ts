declare enum Refs {
  Top,
}
declare module 'aug' {
  import { Refs } from 'pkg'
  export import Alias = Refs
}
