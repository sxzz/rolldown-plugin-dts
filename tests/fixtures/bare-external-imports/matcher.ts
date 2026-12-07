import picomatch, { type PicomatchOptions } from 'picomatch'

export function match(options?: PicomatchOptions): boolean {
  return picomatch.isMatch('a', 'b', options)
}

export const hi = 1
