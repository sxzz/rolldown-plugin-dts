import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fixture } from '../../tests/utils.ts'
import { LanguageContext } from '../custom-language.ts'
import { loadTsgoApi } from '../tsgo.ts'
import { TsgoGenerator } from './tsgo.ts'

const root = fixture('generator/tsgo/vfs')
const moduleUrl = import.meta.resolve('typescript-next')
const tsconfig = path.join(root, 'tsconfig.json')
const a = path.join(root, 'a.ts')
const b = path.join(root, 'b.ts')

let generator: TsgoGenerator | undefined

afterEach(async () => {
  await generator?.dispose()
  generator = undefined
  vi.restoreAllMocks()
})

function createGenerator(vfs = true): TsgoGenerator {
  return new TsgoGenerator({
    moduleUrl,
    cwd: root,
    tsconfig,
    vfs,
    languageContext: new LanguageContext([]),
  })
}

test('concurrent disk emits share configured project membership until the next build', async () => {
  const { Program, Snapshot } = loadTsgoApi(moduleUrl)
  const getSourceFileNames = vi.spyOn(Program.prototype, 'getSourceFileNames')
  const getDefaultProject = vi.spyOn(
    Snapshot.prototype,
    'getDefaultProjectForFile',
  )
  generator = createGenerator(false)
  await generator.init()

  for (let build = 1; build <= 2; build++) {
    const outputs = await Promise.all(
      [a, b, a].map((fileName) => generator!.emit('', fileName)),
    )
    for (const output of outputs) {
      expect(output.error).toBeUndefined()
      expect(output.code).toContain('valueB: number')
    }
    expect(getSourceFileNames).toHaveBeenCalledTimes(build)
    expect(getDefaultProject).not.toHaveBeenCalled()
    await generator.dispose()
    if (build === 1) await generator.init()
  }
})

test('retries configured project membership after a failed request', async () => {
  const { Program } = loadTsgoApi(moduleUrl)
  const getSourceFileNames = vi
    .spyOn(Program.prototype, 'getSourceFileNames')
    .mockRejectedValueOnce(new Error('Failed to load source file names'))
  generator = createGenerator(false)
  await generator.init()

  await expect(generator.emit('', a)).rejects.toThrow(
    'Failed to load source file names',
  )
  expect((await generator.emit('', a)).code).toContain('valueB: number')
  expect(getSourceFileNames).toHaveBeenCalledTimes(2)
})

test('falls back to the default project for a virtual file outside the configured project', async () => {
  const { Snapshot } = loadTsgoApi(moduleUrl)
  const getDefaultProject = vi.spyOn(
    Snapshot.prototype,
    'getDefaultProjectForFile',
  )
  const fileName = path.join(root, 'virtual/outside.ts')
  generator = createGenerator()
  await generator.init()

  const output = await generator.emit('export const outside = 42', fileName)
  expect(output.error).toBeUndefined()
  expect(output.code).toContain('outside = 42')
  expect(getDefaultProject).toHaveBeenCalledExactlyOnceWith(fileName)
})

test('reports a missing project after a configured project cache miss', async () => {
  const { Snapshot } = loadTsgoApi(moduleUrl)
  const getDefaultProject = vi.spyOn(
    Snapshot.prototype,
    'getDefaultProjectForFile',
  )
  const fileName = path.join(root, 'missing.ts')
  generator = createGenerator(false)
  await generator.init()

  const output = await generator.emit('', fileName)
  expect(output.error).toContain(
    `No TypeScript Go project found for ${fileName}`,
  )
  expect(getDefaultProject).toHaveBeenCalledExactlyOnceWith(fileName)
})

test('vfs accumulates files, applies changes, and resets between builds', async () => {
  const aCode = await readFile(a, 'utf8')
  generator = createGenerator()
  await generator.init()

  generator.addFile("export const valueB = 'virtual-b' as const\n", b)
  const first = await generator.emit(aCode, a)
  expect(first.error).toBeUndefined()
  expect(first.code).toContain('valueB: "virtual-b"')

  await generator.emit("export const valueB = 'changed-b' as const\n", b)
  const changed = await generator.emit(aCode, a)
  expect(changed.error).toBeUndefined()
  expect(changed.code).toContain('valueB: "changed-b"')

  const unchanged = await generator.emit(aCode, a)
  expect(unchanged).toEqual(changed)

  await generator.dispose()
  await generator.init()

  const rebuilt = await generator.emit(aCode, a)
  expect(rebuilt.error).toBeUndefined()
  expect(rebuilt.code).toContain('valueB: number')
})

test('vfs uses the specified tsconfig instead of the default project', async () => {
  generator = new TsgoGenerator({
    moduleUrl,
    cwd: root,
    tsconfig: path.join(root, 'tsconfig.build.json'),
    vfs: true,
    languageContext: new LanguageContext([]),
  })
  await generator.init()

  for (const value of [1, 2]) {
    const output = await generator.emit(
      `/** @internal */\nexport const internal = 0\nexport const visible = ${value}\n`,
      a,
    )
    expect(output.error).toBeUndefined()
    expect(output.code).toContain(`visible = ${value}`)
    expect(output.code).not.toContain('internal')
  }
})

test('vfs resolves new files in virtual directories and retains them across updates', async () => {
  const { Program, Snapshot } = loadTsgoApi(moduleUrl)
  const getSourceFileNames = vi.spyOn(Program.prototype, 'getSourceFileNames')
  const getDefaultProject = vi.spyOn(
    Snapshot.prototype,
    'getDefaultProjectForFile',
  )
  const dependency = path.join(root, 'virtual/nested/dependency.ts')
  const entryCode = "export { value } from './virtual/nested/dependency.ts'\n"
  generator = createGenerator()
  await generator.init()
  await generator.emit(await readFile(a, 'utf8'), a)
  expect(getSourceFileNames).toHaveBeenCalledTimes(1)

  generator.addFile("export const value = 'virtual' as const\n", dependency)
  const first = await generator.emit(entryCode, a)
  expect(first.error).toBeUndefined()
  expect(first.code).toContain(
    "export { value } from './virtual/nested/dependency.ts'",
  )

  const output = await generator.emit(
    "import { value } from './virtual/nested/dependency.ts'\nexport const copy = value\n",
    a,
  )
  expect(output.error).toBeUndefined()
  expect(output.code).toContain('copy: "virtual"')

  const outputs = await Promise.all([
    generator.emit('export const value = 42 as const\n', dependency),
    generator.emit(
      "import { value } from './virtual/nested/dependency.ts'\nexport const copy = value\n",
      a,
    ),
  ])
  expect(outputs[0].error).toBeUndefined()
  expect(outputs[0].code).toContain('value: 42')
  expect(outputs[1].error).toBeUndefined()
  expect(outputs[1].code).toContain('copy: 42')
  expect(getDefaultProject).not.toHaveBeenCalled()
})

test.each([
  ['tsgo', moduleUrl],
  ['tsrs', import.meta.resolve('tsrs')],
] as const)(
  '%s re-checks programs on rebuilds',
  async (compiler, moduleUrl) => {
    const root = fixture('generator/typecheck/basic')
    const entry = path.join(root, 'index.ts')
    const generator = new TsgoGenerator({
      compiler,
      moduleUrl,
      cwd: root,
      tsconfig: path.join(root, 'tsconfig.json'),
      vfs: true,
      typecheck: true,
      languageContext: new LanguageContext([]),
    })
    const errorFile = path.join(root, 'error.ts')
    const indexCode = await readFile(entry, 'utf8')
    const emit = async (errorCode: string) => {
      await generator.init()
      try {
        generator.addFile(errorCode, errorFile)
        return await generator.emit(indexCode, entry)
      } finally {
        await generator.dispose()
      }
    }

    expect((await emit("export const value: number = ''")).error).toContain(
      'TS2322',
    )
    expect(await emit('export const value: number = 0')).toMatchObject({
      code: expect.stringContaining('value'),
    })
  },
)
