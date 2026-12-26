import { b } from 'yuku'
import { is } from 'yuku/utils'
import { isRuntimeBindingVariableDeclaration } from './runtime-binding.ts'
import {
  collectPatternIdentifiers,
  getIdFromTSEntityName,
  nameOf,
} from './utils.ts'
import type {
  ChunkExportPlan,
  DeclarationInfo,
  ExportAllInfo,
  InlineExportKind,
  ModuleExports,
  ReExportInfo,
} from './types.ts'
import type { RenderedChunk, TransformPluginContext } from 'rolldown'
import type * as t from 'yuku'

//#region Module exports

interface ImportInfo {
  /** The module specifier as written, unset for `import x = ns.y` */
  source?: string
  /** `default`, `*` for a namespace or an alias, or the imported name */
  imported: string
  typeOnly: boolean
}

export async function collectModuleExports(
  context: TransformPluginContext,
  nodes: t.ProgramStatement[],
  id: string,
): Promise<ModuleExports> {
  const info: ModuleExports = {
    exports: new Map(),
    reExports: [],
    exportAlls: [],
  }
  const imports = collectImports(nodes)

  // Every source is resolved concurrently and once. Resolving a source module
  // loads it, so a barrel file with many re-exports would otherwise load them
  // one by one and delay generating their declarations.
  const resolving = new Map<string, Promise<string | undefined>>()
  const tasks: Promise<void>[] = []
  const resolveSource = (
    specifier: string,
    callback: (source: string | undefined) => void,
  ) => {
    let resolved = resolving.get(specifier)
    if (!resolved) {
      resolved = resolveModule(context, specifier, id)
      resolving.set(specifier, resolved)
    }
    tasks.push(resolved.then(callback))
  }

  for (const node of nodes) {
    switch (node.type) {
      case 'ExportNamedDeclaration': {
        if (node.declaration) {
          for (const name of collectDeclarationNames(node.declaration)) {
            info.exports.set(name, { typeOnly: false, local: name })
          }
          break
        }

        for (const specifier of node.specifiers) {
          const exported = nameOf(specifier.exported)
          const local = nameOf(specifier.local)
          const typeOnly =
            node.exportKind === 'type' || specifier.exportKind === 'type'

          if (node.source) {
            const reExport: ReExportInfo = { local, exported, typeOnly }
            info.reExports.push(reExport)
            resolveSource(node.source.value, (source) => {
              reExport.source = source
            })
            continue
          }

          const imported = imports.get(local)
          if (imported?.source && imported.imported !== '*') {
            // `import { x } from '...'` + `export { x }` re-exports `x`
            const reExport: ReExportInfo = {
              local: imported.imported,
              exported,
              typeOnly: typeOnly || imported.typeOnly,
            }
            info.reExports.push(reExport)
            resolveSource(imported.source, (source) => {
              reExport.source = source
            })
            continue
          }

          info.exports.set(exported, {
            typeOnly: typeOnly || !!imported?.typeOnly,
            // a namespace import or an alias declares nothing here
            local: imported ? undefined : local,
          })
        }
        break
      }

      case 'ExportDefaultDeclaration':
        info.exports.set('default', { typeOnly: false })
        break

      case 'ExportAllDeclaration': {
        const typeOnly = node.exportKind === 'type'
        if (node.exported) {
          info.exports.set(nameOf(node.exported), { typeOnly })
          break
        }

        const exportAll: ExportAllInfo = {
          rawSource: node.source.value,
          typeOnly,
        }
        info.exportAlls.push(exportAll)
        resolveSource(node.source.value, (source) => {
          exportAll.source = source
        })
        break
      }
    }
  }

  await Promise.all(tasks)
  return info
}

function collectImports(nodes: t.ProgramStatement[]): Map<string, ImportInfo> {
  const imports = new Map<string, ImportInfo>()

  for (const node of nodes) {
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        imports.set(specifier.local.name, {
          source: node.source.value,
          imported:
            specifier.type === 'ImportSpecifier'
              ? nameOf(specifier.imported)
              : specifier.type === 'ImportDefaultSpecifier'
                ? 'default'
                : '*',
          typeOnly:
            node.importKind === 'type' ||
            ('importKind' in specifier && specifier.importKind === 'type'),
        })
      }
    } else if (node.type === 'TSImportEqualsDeclaration') {
      // `import x = require('...')` or `import x = ns.y`, an alias of unknown
      // origin
      imports.set(node.id.name, { imported: '*', typeOnly: false })
    }
  }

  return imports
}

function collectDeclarationNames(node: t.Node): string[] {
  if (node.type === 'VariableDeclaration') {
    return node.declarations.flatMap((decl) =>
      collectPatternIdentifiers(decl.id).map(({ name }) => name),
    )
  }

  if ('id' in node && node.id) {
    if (node.id.type !== 'Identifier' && node.id.type !== 'TSQualifiedName') {
      return []
    }

    const id = getIdFromTSEntityName(node.id)
    return id.type === 'Identifier' ? [id.name] : []
  }

  return []
}

async function resolveModule(
  context: TransformPluginContext,
  specifier: string,
  importer: string,
): Promise<string | undefined> {
  const resolved = await context.resolve(specifier, importer)
  if (!resolved || resolved.external) return

  return resolved.id
}

/** The declaration an export refers to: its module and its local name */
export interface ExportOrigin {
  id: string
  local: string
}

/**
 * Follows an export through imports, re-exports and `export *` to the module
 * that declares it. Returns nothing when that cannot be told for sure, e.g.
 * for a namespace, an external module or an ambiguous `export *`.
 */
export function resolveExportOrigin(
  moduleExportsMap: Map<string, ModuleExports>,
  id: string,
  name: string,
  seen: Set<string> = new Set(),
): ExportOrigin | undefined {
  const key = `${id}\0${name}`
  if (seen.has(key)) return
  seen.add(key)

  const info = moduleExportsMap.get(id)
  if (!info) return

  const exported = info.exports.get(name)
  if (exported) {
    return exported.local === undefined
      ? undefined
      : { id, local: exported.local }
  }

  const reExport = info.reExports.find(({ exported }) => exported === name)
  if (reExport) {
    return reExport.source
      ? resolveExportOrigin(
          moduleExportsMap,
          reExport.source,
          reExport.local,
          seen,
        )
      : undefined
  }

  if (name === 'default') return
  let origin: ExportOrigin | undefined
  for (const exportAll of info.exportAlls) {
    if (!exportAll.source) continue
    const found = resolveExportOrigin(
      moduleExportsMap,
      exportAll.source,
      name,
      new Set(seen),
    )
    if (!found) continue
    // TypeScript does not export a name that two `export *` provide
    if (origin && (origin.id !== found.id || origin.local !== found.local)) {
      return
    }
    origin = found
  }
  return origin
}

// #endregion

//#region Chunk export plan

interface ChunkExports {
  typeOnlyNames: Set<string>
  typeOnlyExportAllSources: Set<string>
  /**
   * Names the chunk exports as values, the only ones that may be attached back
   * to their declaration. A type only export has to stay a specifier to keep
   * its `type` modifier.
   */
  inlineNames: Set<string>
}

/**
 * Resolves what the chunk exports and how each export is emitted: which names
 * are type only, and which declarations get their `export` keyword back.
 */
export function planChunkExports(
  chunk: RenderedChunk,
  moduleExportsMap: Map<string, ModuleExports>,
  exportsByModule: ResolvedModuleExports,
  nodes: t.ProgramStatement[],
  getDeclaration: (declarationId: number) => DeclarationInfo,
  cjsDefault: boolean,
): ChunkExportPlan {
  const { typeOnlyNames, typeOnlyExportAllSources, inlineNames } =
    collectChunkExports(chunk, moduleExportsMap, exportsByModule)
  const { kinds, allowExportAssignment } = planInlineExports(
    nodes,
    inlineNames,
    getDeclaration,
    cjsDefault,
  )

  return {
    typeOnlyNames,
    typeOnlyExportAllSources,
    inlineKinds: kinds,
    allowExportAssignment,
  }
}

function collectChunkExports(
  chunk: RenderedChunk,
  moduleExportsMap: Map<string, ModuleExports>,
  exportsByModule: ResolvedModuleExports,
): ChunkExports {
  const roots =
    chunk.facadeModuleId && moduleExportsMap.has(chunk.facadeModuleId)
      ? [chunk.facadeModuleId]
      : chunk.moduleIds
  const mergedExports = new Map<string, boolean>()

  for (const root of roots) {
    const exports = exportsByModule.get(root)
    if (exports) {
      for (const [name, typeOnly] of exports) {
        setExportTypeOnly(mergedExports, name, typeOnly)
      }
    }
  }

  const typeOnlyExportAllSources = collectTypeOnlyExportAllSources(
    roots,
    moduleExportsMap,
  )

  const typeOnlyNames = new Set<string>()
  const inlineNames = new Set<string>()
  for (const [name, typeOnly] of mergedExports) {
    if (typeOnly) typeOnlyNames.add(name)
    else inlineNames.add(name)
  }

  return { typeOnlyNames, typeOnlyExportAllSources, inlineNames }
}

/**
 * Collects the external sources the chunk re-exports with `export type *`.
 * Rolldown hoists an external `export *` of a local module that is reached
 * through `export *` into the chunk, so follow those chains. A source that is
 * also re-exported as a value stays a value export.
 */
function collectTypeOnlyExportAllSources(
  roots: readonly string[],
  moduleExportsMap: Map<string, ModuleExports>,
): Set<string> {
  const typeOnlySources = new Set<string>()
  const valueSources = new Set<string>()
  // module id to whether it was only reached through `export type *`
  const visited = new Map<string, boolean>()

  for (const root of roots) visit(root, false)

  for (const source of valueSources) typeOnlySources.delete(source)
  return typeOnlySources

  function visit(id: string, typeOnly: boolean): void {
    const prev = visited.get(id)
    if (prev === false || prev === typeOnly) return
    visited.set(id, typeOnly)

    const moduleExports = moduleExportsMap.get(id)
    if (!moduleExports) return

    for (const exportAll of moduleExports.exportAlls) {
      const exportAllTypeOnly = typeOnly || exportAll.typeOnly
      if (exportAll.source) {
        visit(exportAll.source, exportAllTypeOnly)
      } else if (exportAllTypeOnly) {
        typeOnlySources.add(exportAll.rawSource)
      } else {
        valueSources.add(exportAll.rawSource)
      }
    }
  }
}

/** Module id to every name it exports, and whether that export is type only */
export type ResolvedModuleExports = ReadonlyMap<
  string,
  ReadonlyMap<string, boolean>
>

/**
 * Resolves the exports of every module through re-exports and `export *`.
 * The result is shared by all chunks of a build and must not be mutated.
 *
 * Whether an export is type only is a fixed point: a name is type only until
 * any path exports it as a value. A re-export takes the value of its source
 * once that is known, and falls back to its own syntax when the source never
 * exports the name.
 */
export function resolveAllModuleExports(
  moduleExportsMap: Map<string, ModuleExports>,
): ResolvedModuleExports {
  const exportsByModule = new Map<string, Map<string, boolean>>()

  for (const [id, info] of moduleExportsMap) {
    exportsByModule.set(
      id,
      new Map(
        Array.from(info.exports, ([name, { typeOnly }]) => [name, typeOnly]),
      ),
    )
  }

  const propagate = () => {
    let changed = true
    while (changed) {
      changed = false

      for (const [id, info] of moduleExportsMap) {
        const exports = exportsByModule.get(id)!

        for (const reExport of info.reExports) {
          const sourceExports =
            reExport.source && exportsByModule.get(reExport.source)
          let typeOnly = reExport.typeOnly
          if (sourceExports) {
            const sourceTypeOnly = sourceExports.get(reExport.local)
            // not known yet, or never exported by the source
            if (sourceTypeOnly === undefined) continue
            typeOnly ||= sourceTypeOnly
          }
          if (setExportTypeOnly(exports, reExport.exported, typeOnly)) {
            changed = true
          }
        }

        for (const exportAll of info.exportAlls) {
          if (!exportAll.source) continue

          const sourceExports = exportsByModule.get(exportAll.source)
          if (!sourceExports) continue

          for (const [name, typeOnly] of sourceExports) {
            if (name === 'default') continue
            if (
              setExportTypeOnly(exports, name, exportAll.typeOnly || typeOnly)
            ) {
              changed = true
            }
          }
        }
      }
    }
  }

  // A re-export of a name its source never exports, e.g. one that comes from
  // `export * from 'external'`, gets the type-only-ness of its own syntax,
  // which then propagates further. A re-export forwarding another one that
  // still waits for this fallback, directly or through `export *`, waits as
  // well, so that it takes the fallback's value instead of its own. Only a
  // cycle falls back at once.
  for (;;) {
    propagate()

    const unresolved: [Map<string, boolean>, ReExportInfo][] = []
    const waiting = new Set<string>()
    for (const [id, info] of moduleExportsMap) {
      const exports = exportsByModule.get(id)!
      for (const reExport of info.reExports) {
        if (exports.has(reExport.exported)) continue
        unresolved.push([exports, reExport])
        waiting.add(`${id}\0${reExport.exported}`)
      }
    }
    if (!unresolved.length) break

    // whether a module may still get the name from a fallback, directly or
    // through its `export *`
    const isWaiting = (
      id: string,
      name: string,
      seen = new Set<string>(),
    ): boolean => {
      const key = `${id}\0${name}`
      if (seen.has(key)) return false
      seen.add(key)
      if (waiting.has(key)) return true
      if (name === 'default') return false
      return !!moduleExportsMap
        .get(id)
        ?.exportAlls.some(
          ({ source }) => !!source && isWaiting(source, name, seen),
        )
    }
    const ready = unresolved.filter(
      ([, { source, local }]) => !source || !isWaiting(source, local),
    )
    for (const [exports, reExport] of ready.length ? ready : unresolved) {
      exports.set(reExport.exported, reExport.typeOnly)
    }
  }

  return exportsByModule
}

function setExportTypeOnly(
  exports: Map<string, boolean>,
  name: string,
  typeOnly: boolean,
): boolean {
  const current = exports.get(name)
  if (current === false || current === typeOnly) return false

  if (current === undefined || !typeOnly) {
    exports.set(name, typeOnly)
    return true
  }

  return false
}

// #endregion

//#region Inline export

interface InlineExportPlan {
  /** Declaration id to the `export` form the declaration gets back */
  kinds: Map<number, InlineExportKind>
  /** Whether `export = x` may still be emitted for the `cjsDefault` option */
  allowExportAssignment: boolean
}

interface LocalExport {
  local: string
  typeOnly: boolean
  specifier: t.ExportSpecifier
}

/**
 * Collects the `export { local as exported }` statements of a chunk, i.e. the
 * exports that could be attached back to their declaration. Re-exports
 * (`export { x } from '...'`) are not local and therefore skipped.
 */
function getLocalExportsMap(
  nodes: t.ProgramStatement[],
): Map<string /* exported */, LocalExport> {
  const exportsMap = new Map<string, LocalExport>()

  for (const node of nodes) {
    if (
      node.type !== 'ExportNamedDeclaration' ||
      node.declaration ||
      node.source
    ) {
      continue
    }

    for (const specifier of node.specifiers) {
      if (specifier.type !== 'ExportSpecifier') continue

      exportsMap.set(nameOf(specifier.exported), {
        local: nameOf(specifier.local),
        typeOnly: node.exportKind === 'type' || specifier.exportKind === 'type',
        specifier,
      })
    }
  }

  return exportsMap
}

/**
 * Decides which declarations get their `export` keyword back, so that a
 * declaration written as `export declare const x` is emitted as
 * `export declare const x` instead of `declare const x` + `export { x }`.
 *
 * A declaration qualifies only if it was exported inline in its own source
 * file, the chunk exports it as a value under its own name, and every
 * declaration it merges with qualifies as well. The specifiers of the
 * re-attached exports are removed here, before `patchImportExport` runs, so
 * that both stay in sync.
 */
function planInlineExports(
  nodes: t.ProgramStatement[],
  inlineNames: Set<string>,
  getDeclaration: (declarationId: number) => DeclarationInfo,
  cjsDefault: boolean,
): InlineExportPlan {
  const exportsMap = getLocalExportsMap(nodes)
  const allowExportAssignment = hasOnlyDefaultExport(nodes)
  const kinds = new Map<number, InlineExportKind>()
  const removed = new Set<t.ExportSpecifier>()

  // declarations of the chunk, and the names they bind after bundling
  const declNames = new Map<number /* declaration id */, string[]>()
  const nameDecls = new Map<string, number[] /* declaration ids */>()
  for (const node of nodes) {
    if (!isRuntimeBindingVariableDeclaration(node)) continue

    const { id, init } = node.declarations[0]
    const declarationId = init.elements[0].value as number
    const names = (id.elements as t.Identifier[]).map(({ name }) => name)

    declNames.set(declarationId, names)
    for (const name of names) {
      const decls = nameDecls.get(name)
      if (decls) decls.push(declarationId)
      else nameDecls.set(name, [declarationId])
    }
  }

  const named = new Set<number>()
  for (const [declarationId, names] of declNames) {
    if (getDeclaration(declarationId).exportType !== 'named') continue
    if (names.every(isInlinableName)) named.add(declarationId)
  }

  // Merged declarations — overloads, `function` + `namespace`, ... — share a
  // name and a single export specifier. TypeScript requires all of them to be
  // exported or all of them to be local, so keep a group only if every
  // declaration of it qualifies.
  let changed = true
  while (changed) {
    changed = false

    for (const declarationId of named) {
      const complete = declNames
        .get(declarationId)!
        .every((name) => nameDecls.get(name)!.every((id) => named.has(id)))
      if (!complete) {
        named.delete(declarationId)
        changed = true
      }
    }
  }

  for (const declarationId of named) {
    kinds.set(declarationId, 'named')
    for (const name of declNames.get(declarationId)!) {
      removed.add(exportsMap.get(name)!.specifier)
    }
  }

  const defaultExport = exportsMap.get('default')
  if (
    defaultExport &&
    !defaultExport.typeOnly &&
    inlineNames.has('default') &&
    // `export = x` wins over `export default x`
    (!cjsDefault || !allowExportAssignment)
  ) {
    for (const [declarationId, names] of declNames) {
      const declaration = getDeclaration(declarationId)
      if (
        declaration.exportType !== 'default' ||
        names.length !== 1 ||
        names[0] !== defaultExport.local ||
        // a merged declaration cannot be exported as `export default`
        nameDecls.get(names[0])!.length !== 1 ||
        !isInlinableDefaultDeclaration(declaration.decl)
      ) {
        continue
      }

      kinds.set(declarationId, 'default')
      removed.add(defaultExport.specifier)
      break
    }
  }

  if (removed.size) {
    for (const node of nodes) {
      if (node.type !== 'ExportNamedDeclaration') continue

      node.specifiers = node.specifiers.filter(
        (specifier) => !removed.has(specifier),
      )
    }
  }

  return { kinds, allowExportAssignment }

  function isInlinableName(name: string): boolean {
    if (!inlineNames.has(name)) return false

    // the declaration has to be exported under its own name, an alias such as
    // `export { x as y }` has to stay a specifier
    const exported = exportsMap.get(name)
    return !!exported && exported.local === name && !exported.typeOnly
  }
}

/** Whether `default` is the only name the chunk exports */
function hasOnlyDefaultExport(nodes: t.ProgramStatement[]): boolean {
  let hasDefault = false

  for (const node of nodes) {
    if (node.type === 'ExportAllDeclaration') return false
    if (node.type === 'ExportDefaultDeclaration') {
      hasDefault = true
      continue
    }
    if (node.type !== 'ExportNamedDeclaration') continue
    if (node.declaration) return false

    for (const specifier of node.specifiers) {
      if (nameOf(specifier.exported) !== 'default') return false
      hasDefault = true
    }
  }

  return hasDefault
}

/** `export default` only accepts a class, function or interface declaration */
function isInlinableDefaultDeclaration(node: t.Node): boolean {
  return is.oneOf(node, [
    'ClassDeclaration',
    'FunctionDeclaration',
    'TSDeclareFunction',
    'TSInterfaceDeclaration',
  ])
}

export function inlineExportDeclaration(
  decl: t.Declaration,
  kind: InlineExportKind,
): t.ProgramStatement {
  if (kind === 'default' && 'declare' in decl) {
    // `export default declare class X {}` is invalid
    decl.declare = false
  }

  const exported: t.ProgramStatement =
    kind === 'default'
      ? b.ExportDefaultDeclaration({
          declaration: decl as t.ExportDefaultDeclarationKind,
        })
      : b.ExportNamedDeclaration({ declaration: decl })

  // the comments have to lead the `export` keyword, TypeScript ignores a doc
  // comment sitting between `export` and the declaration
  exported.comments = decl.comments
  decl.comments = undefined

  return exported
}

// #endregion
