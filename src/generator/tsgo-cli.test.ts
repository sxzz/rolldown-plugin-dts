import fs from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { fixture, getTsgoPath } from '../../tests/utils.ts'
import { LanguageContext } from '../custom-language.ts'
import { TsgoCliGenerator } from './tsgo-cli.ts'

test('tsgo CLI does not emit next to sources outside the tsconfig directory', async () => {
  const fixtureDir = fixture('generator/tsgo/outside-root')
  const source = path.join(fixtureDir, 'shared/greet.ts')
  const strayDts = path.join(fixtureDir, 'shared/greet.d.ts')
  const cli = new TsgoCliGenerator({
    tsgoPath: getTsgoPath(),
    tsconfig: path.join(fixtureDir, 'pkg/tsconfig.json'),
    languageContext: new LanguageContext([]),
  })

  await rm(strayDts, { force: true })
  try {
    await cli.init()
    const result = await cli.emit('', source)
    expect(result.code).toContain('interface Greeting')
    expect(fs.existsSync(strayDts)).toBe(false)
  } finally {
    await cli.dispose()
    await rm(strayDts, { force: true })
  }
})

test('tsgo CLI fails on type errors with `typecheck`', async () => {
  const fixtureDir = fixture('generator/typecheck/basic')
  const options = {
    tsgoPath: getTsgoPath(),
    tsconfig: path.join(fixtureDir, 'tsconfig.json'),
    languageContext: new LanguageContext([]),
  }

  const unchecked = new TsgoCliGenerator(options)
  try {
    await unchecked.init()
    const result = await unchecked.emit('', path.join(fixtureDir, 'error.ts'))
    expect(result.code).toContain('declare const value: number')
  } finally {
    await unchecked.dispose()
  }

  // Point the OS temp dir at a fresh directory, so temp directories created by
  // tests running in parallel cannot be mistaken for a leak.
  const tempDir = await mkdtemp(path.join(tmpdir(), 'tsgo-cli-cleanup-'))
  vi.stubEnv('TMPDIR', tempDir)
  vi.stubEnv('TEMP', tempDir)
  vi.stubEnv('TMP', tempDir)
  const checked = new TsgoCliGenerator({ ...options, typecheck: true })
  try {
    await expect(checked.init()).rejects.toThrow(
      /tsgo process exited.*error\.ts.*TS2322/s,
    )
    expect(await readdir(tempDir)).toEqual([])
  } finally {
    await checked.dispose()
    vi.unstubAllEnvs()
    await rm(tempDir, { recursive: true, force: true })
  }
})
