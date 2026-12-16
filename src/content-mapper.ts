import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { getExtendsChain } from 'get-tsconfig'
import { isFilePath } from './utils/path.ts'

export interface ContentMapperConfig {
  package: string
  extensions?: string[]
}

/**
 * Returns the file extensions handled by the content mappers of `tsconfig`.
 * A mapper without `extensions` falls back to
 * `typescript.contentMapper.extensions` in its package manifest, as TypeScript
 * does.
 */
export function getContentMapperExtensions(
  tsconfig: string,
  mappers: ContentMapperConfig[],
): string[] {
  let configFile: string | undefined
  return [
    ...new Set(
      mappers.flatMap((mapper) => {
        if (mapper.extensions) return mapper.extensions
        configFile ??= findContentMappersConfig(tsconfig)
        return readManifestExtensions(mapper.package, configFile)
      }),
    ),
  ]
}

// TypeScript resolves mapper packages from the config that declares
// `contentMappers`: the tsconfig itself, or else the last config it extends
// that declares them.
function findContentMappersConfig(tsconfig: string): string {
  const chain = getExtendsChain(tsconfig)
  const configs = new Map(chain.map(({ path, config }) => [path, config]))
  const find = (file: string): string | undefined => {
    const config = configs.get(file)
    if (!config) return
    if ('contentMappers' in config) return file
    for (const parent of [config.extends ?? []].flat().toReversed()) {
      const found = find(parent)
      if (found) return found
    }
  }
  return realpathSync(find(chain[0].path) ?? tsconfig)
}

function readManifestExtensions(name: string, configFile: string): string[] {
  const packageDir = resolvePackageDir(name, path.dirname(configFile))
  if (!packageDir) return []
  try {
    const manifest = JSON.parse(
      readFileSync(path.join(packageDir, 'package.json'), 'utf8'),
    )
    const extensions = manifest.typescript?.contentMapper?.extensions
    return Array.isArray(extensions) ? extensions : []
  } catch {
    return []
  }
}

// Matches TypeScript's lookup: a path is a directory relative to the config,
// and a package name is found in the nearest `node_modules` directory.
function resolvePackageDir(name: string, dir: string): string | undefined {
  if (isFilePath(name)) return path.resolve(dir, name)
  const packageName = name
    .split('/')
    .slice(0, name[0] === '@' ? 2 : 1)
    .join('/')
  while (true) {
    const candidate = path.join(dir, 'node_modules', packageName)
    if (
      path.basename(dir) !== 'node_modules' &&
      statSync(candidate, { throwIfNoEntry: false })?.isDirectory()
    ) {
      return candidate
    }
    const parent = path.dirname(dir)
    if (parent === dir) return
    dir = parent
  }
}
