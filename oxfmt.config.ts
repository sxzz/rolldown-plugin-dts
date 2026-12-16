import { oxfmtConfig } from '@sxzz/eslint-config/oxfmt'
import { defineConfig } from 'oxfmt'

export default defineConfig({
  ...oxfmtConfig,
  ignorePatterns: [...oxfmtConfig.ignorePatterns, 'tests/rollup-plugin-dts'],
})
