import { Unused } from 'effects'
import { PicomatchOptions } from 'picomatch'

export interface Shared {}

export interface UnusedShared {
  type: Unused
  options: PicomatchOptions
}
