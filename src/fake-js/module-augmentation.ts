import path from 'node:path'
import { parse } from 'yuku'
import { filename_dts_to, RE_DTS, RE_NODE_MODULES } from '../filename.ts'
import { isFilePath } from '../utils/path.ts'
import { resolveExportOrigin, type ExportOrigin } from './exports.ts'
import { isRuntimeBindingVariableDeclaration } from './runtime-binding.ts'
import { collectPatternIdentifiers, getIdFromTSEntityName } from './utils.ts'
import type { Logger } from '../options.ts'
import type {
  LocalDeclaration,
  ModuleAugmentation,
  ModuleExports,
} from './types.ts'
import type {
  PluginContext,
  RenderedChunk,
  TransformPluginContext,
} from 'rolldown'
import type * as t from 'yuku'

/**
 * Resolves the module a `declare module '...'` augments. Only modules bundled
 * by this plugin are returned: augmentations of external or unknown modules
 * keep their specifier.
 */
export async function resolveAugmentation(
  context: TransformPluginContext,
  decl: t.TSModuleDeclaration,
  importer: string,
  logger: Logger | undefined,
): Promise<ModuleAugmentation | undefined> {
  if (decl.kind !== 'module' || decl.id.type !== 'Literal') return

  const specifier = decl.id.value
  const resolved = await context.resolve(specifier, importer)
  if (resolved && !resolved.external && RE_DTS.test(resolved.id)) {
    return { specifier, raw: decl.id.raw, target: resolved.id, importer }
  }

  if (!isFilePath(specifier)) return
  const reporter = logger ?? context
  reporter.warn(
    `\`declare module ${JSON.stringify(specifier)}\` in ${importer} cannot be resolved and is kept as-is.`,
  )
}

export interface AugmentationRenderInfo {
  chunks: Record<string, RenderedChunk>
  moduleExportsMap: Map<string, ModuleExports>
  localDeclarationsMap: Map<string, Map<string, LocalDeclaration>>
  minifyInternalExports?: boolean
  logger?: Logger
}

/**
 * Points a module augmentation at the file of a chunk that exports what it
 * augments, see the README for the order the chunks are tried in.
 *
 * `renderChunk` may run again for the same declaration, e.g. in watch mode, so
 * the specifier is always set from the original one.
 */
export function renderAugmentation(
  context: PluginContext,
  decl: t.TSModuleDeclaration,
  augmentation: ModuleAugmentation,
  chunk: RenderedChunk,
  info: AugmentationRenderInfo,
): void {
  const specifier = getChunkSpecifier(context, decl, augmentation, chunk, info)
  const id = decl.id as t.StringLiteral
  id.value = specifier ?? augmentation.specifier
  id.raw = specifier ? JSON.stringify(specifier) : augmentation.raw
}

function getChunkSpecifier(
  context: PluginContext,
  decl: t.TSModuleDeclaration,
  { specifier, target, importer }: ModuleAugmentation,
  chunk: RenderedChunk,
  info: AugmentationRenderInfo,
): string | undefined {
  const statement = `\`declare module ${JSON.stringify(specifier)}\` in ${importer}`
  const filePath = isFilePath(specifier)
  const chunks = Object.values(info.chunks)

  const targetChunk = chunks.find((chunk) => chunk.moduleIds.includes(target))
  if (!targetChunk) {
    // A package name keeps augmenting the installed package, as before.
    if (filePath) {
      const reporter = info.logger ?? context
      reporter.warn(
        `${statement} is kept as-is: ${target} is not bundled into any chunk.`,
      )
    }
    return
  }

  if (!filePath && RE_NODE_MODULES.test(target)) {
    return context.error(
      `${statement} augments a package that is bundled into the output (${target}). The augmentation would not apply to the bundled copy. Mark the package as external.`,
    )
  }

  // TypeScript merges an augmentation into the export of the same name, so
  // the chunk must export every augmented declaration under its own name.
  const names = collectAugmentedNames(decl)
  const origins = names.map((name) =>
    resolveExportOrigin(info.moduleExportsMap, target, name),
  )
  const isEntryExporting = (candidate: RenderedChunk) => {
    const facade = candidate.isEntry && candidate.facadeModuleId
    return (
      !!facade &&
      names.every((name, i) => {
        const origin = origins[i]
        if (!origin || !candidate.exports.includes(name)) return false
        const exported = resolveExportOrigin(
          info.moduleExportsMap,
          facade,
          name,
        )
        return exported?.id === origin.id && exported.local === origin.local
      })
    )
  }

  const found =
    // the public entry paths come first, sorted for a stable choice
    [
      targetChunk,
      ...chunks
        .filter(
          (candidate) =>
            candidate !== targetChunk && RE_DTS.test(candidate.fileName),
        )
        .toSorted((a, b) => a.fileName.localeCompare(b.fileName, 'en')),
    ].find(isEntryExporting) ||
    (isSharedChunkExporting(targetChunk, names, origins, info)
      ? targetChunk
      : undefined)
  if (!found) {
    const reporter = info.logger ?? context
    reporter.warn(
      `${statement} is kept as-is: no chunk exports ${names
        .map((name) => `\`${name}\``)
        .join(', ')} of ${target} under the same name.`,
    )
    return
  }

  const fileName = path.posix.relative(
    path.posix.dirname(chunk.fileName),
    filename_dts_to(found.fileName, 'js'),
  )
  return fileName.startsWith('../') ? fileName : `./${fileName}`
}

/**
 * Whether a chunk that is not an entry exports every augmented declaration
 * under its own name. Without `minifyInternalExports`, such a chunk exports its
 * bindings under their own names, so the name a declaration is bound to in the
 * chunk, read from the rendered code of its module, is the name it is exported
 * under. Deconflicting renames it, e.g. to `Foo$1`, when another module of the
 * chunk binds the same name.
 */
function isSharedChunkExporting(
  candidate: RenderedChunk,
  names: string[],
  origins: (ExportOrigin | undefined)[],
  info: AugmentationRenderInfo,
): boolean {
  if (candidate.isEntry || info.minifyInternalExports !== false) return false

  return names.every((name, i) => {
    const origin = origins[i]
    return (
      !!origin &&
      candidate.exports.includes(name) &&
      getRenderedBinding(candidate, origin, info) === name
    )
  })
}

/** The name a declaration is bound to in the chunk it was bundled into */
function getRenderedBinding(
  chunk: RenderedChunk,
  { id, local }: ExportOrigin,
  info: AugmentationRenderInfo,
): string | undefined {
  const declaration = info.localDeclarationsMap.get(id)?.get(local)
  const code = chunk.modules[id]?.code
  if (!declaration || !code) return

  const { program } = parse(code, { lang: 'js', sourceType: 'module' })
  for (const node of program.body) {
    if (!isRuntimeBindingVariableDeclaration(node)) continue
    const { id: pattern, init } = node.declarations[0]
    if (init.elements[0].value !== declaration.declarationId) continue
    const binding = pattern.elements[declaration.index]
    return binding?.type === 'Identifier' ? binding.name : undefined
  }
}

/** Names of the top-level declarations an augmentation merges into its module */
function collectAugmentedNames(decl: t.TSModuleDeclaration): string[] {
  const names: string[] = []
  for (const stmt of decl.body?.body || []) {
    const node =
      stmt.type === 'ExportNamedDeclaration' && stmt.declaration
        ? stmt.declaration
        : stmt
    switch (node.type) {
      case 'VariableDeclaration':
        for (const declarator of node.declarations) {
          names.push(
            ...collectPatternIdentifiers(declarator.id).map(({ name }) => name),
          )
        }
        break
      case 'TSModuleDeclaration':
        if (node.id.type !== 'Literal' && node.kind !== 'global') {
          const id = getIdFromTSEntityName(node.id as t.TSTypeName)
          if (id.type === 'Identifier') names.push(id.name)
        }
        break
      case 'TSInterfaceDeclaration':
      case 'TSTypeAliasDeclaration':
      case 'TSEnumDeclaration':
      case 'ClassDeclaration':
      case 'FunctionDeclaration':
      case 'TSDeclareFunction':
        if (node.id) names.push(node.id.name)
        break
    }
  }
  return names
}
