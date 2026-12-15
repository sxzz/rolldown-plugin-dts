import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import url, { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { fixture } from '../tests/utils.ts'
import { LanguageContext } from './custom-language.ts'
import { TsgoGenerator } from './generator/tsgo.ts'
import { loadTsgoApi, loadTsgoFileSystem } from './tsgo.ts'

const root = fixture('generator/tsgo/vfs')
const moduleUrl = import.meta.resolve('typescript-next')
const tsconfig = path.join(root, 'tsconfig.json')

test.each([
  '',
  fileURLToPath(moduleUrl),
  './node_modules/typescript-next/lib/version.cjs',
  'typescript-next',
  'https://example.com/typescript.js',
  'file:/typescript/lib/version.cjs',
  'file:///invalid%xx',
])('rejects invalid moduleUrl %j', async (invalidModuleUrl) => {
  const message = 'The `tsgo.moduleUrl` option must be a valid file:// URL'
  expect(() => loadTsgoApi(invalidModuleUrl)).toThrow(message)
  expect(() => loadTsgoFileSystem(invalidModuleUrl)).toThrow(message)
  await expect(
    new TsgoGenerator({
      moduleUrl: invalidModuleUrl,
      cwd: root,
      tsconfig,
      vfs: false,
      languageContext: new LanguageContext([]),
    }).init(),
  ).rejects.toThrow(message)
})

test('loads the API from an aliased moduleUrl next to another typescript', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rolldown-plugin-dts-'))
  try {
    const writePackage = async (
      name: string,
      files: Record<string, string>,
    ) => {
      for (const [file, content] of Object.entries(files)) {
        const filePath = path.join(dir, 'node_modules', name, file)
        await mkdir(path.dirname(filePath), { recursive: true })
        await writeFile(filePath, content)
      }
    }
    await writePackage('typescript', {
      'package.json': JSON.stringify({ name: 'typescript', version: '5.9.3' }),
      'async.js': 'module.exports = { Program: class {} }',
    })
    await writePackage('typescript-next', {
      'package.json': JSON.stringify({
        name: 'typescript',
        version: '7.1.0',
        exports: { '.': './lib/version.cjs', './async': './async.js' },
      }),
      'lib/version.cjs': '',
      'async.js':
        'module.exports = { Program: class { getDeclarationEmit() {} } }',
    })

    const aliasedModuleUrl = url.pathToFileURL(
      path.join(dir, 'node_modules/typescript-next/lib/version.cjs'),
    ).href
    expect(
      loadTsgoApi(aliasedModuleUrl).Program.prototype.getDeclarationEmit,
    ).toBeTypeOf('function')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
