import { Options } from 'attributed-pkg' with { mode: 'test' }

interface Unused {
  options: Options
}

export interface Public {
  value: number
}
