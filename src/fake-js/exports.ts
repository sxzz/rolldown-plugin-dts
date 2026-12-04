import { b } from 'yuku'
import { is } from 'yuku/utils'
import { collectParams } from './dependency.ts'
import { isRuntimeBindingVariableDeclaration } from './runtime-binding.ts'
import {
  collectPatternIdentifiers,
  getIdFromTSEntityName,
  nameOf,
} from './utils.ts'
import type {
  ChunkExportPlan,
  DeclarationInfo,
  Dep,
  ExportAliasMerge,
  InlineExportKind,
  ModuleExports,
  TypeParams,
} from './types.ts'
import type { RenderedChunk, TransformPluginContext } from 'rolldown'
import type * as t from 'yuku'

//#region Module exports

export async function collectModuleExports(
  context: TransformPluginContext,
  nodes: t.ProgramStatement[],
  id: string,
): Promise<ModuleExports> {
  const info: ModuleExports = {
    typeOnlyLocals: new Set(),
    exports: new Map(),
    reExports: [],
    exportAlls: [],
  }

  for (const node of nodes) {
    collectTypeOnlyLocals(node, info.typeOnlyLocals)
  }

  // Resolve every export source concurrently. Resolving a source module loads
  // it, so a barrel file with many re-exports would otherwise load them one by
  // one and delay generating their declarations.
  const sources = await Promise.all(
    nodes.map((node) =>
      node.type === 'ExportNamedDeclaration' ||
      (node.type === 'ExportAllDeclaration' && !node.exported)
        ? resolveExportSource(context, node.source, id)
        : undefined,
    ),
  )
  for (const [i, node] of nodes.entries()) {
    collectExportInfo(node, sources[i], info)
  }

  return info
}

function collectTypeOnlyLocals(
  node: t.ProgramStatement,
  typeOnlyLocals: Set<string>,
): void {
  if (node.type !== 'ImportDeclaration') return

  for (const specifier of node.specifiers) {
    if (
      node.importKind === 'type' ||
      ('importKind' in specifier && specifier.importKind === 'type')
    ) {
      typeOnlyLocals.add(specifier.local.name)
    }
  }
}

function collectDeclarationBindings(node: t.Node): t.Identifier[] {
  if (node.type === 'VariableDeclaration') {
    return node.declarations.flatMap((decl) =>
      collectPatternIdentifiers(decl.id),
    )
  }

  if ('id' in node && node.id) {
    if (node.id.type !== 'Identifier' && node.id.type !== 'TSQualifiedName') {
      return []
    }

    const id = getIdFromTSEntityName(node.id)
    return id.type === 'Identifier' ? [id] : []
  }

  return []
}

function collectDeclarationNames(node: t.Node): string[] {
  return collectDeclarationBindings(node).map(({ name }) => name)
}

/** A declaration that `transform` turns into a binding of its own name */
function isNamedDeclaration(node: t.Node): boolean {
  if (node.type === 'TSImportEqualsDeclaration') return false
  if (node.type === 'TSModuleDeclaration') return node.kind === 'namespace'
  return node.type === 'TSDeclareFunction' || is.Declaration(node)
}

/**
 * TypeScript lets a declaration and an `export { local as name }` share an
 * exported name when their meanings differ, e.g. a type and a value:
 *
 * ```ts
 * export interface Foo {}
 * declare const foo: Foo
 * export { foo as Foo }
 * ```
 *
 * A JavaScript module can export a name only once, so the bundler would keep
 * one of the two and drop the other. Renaming the local to the exported name
 * merges them into one binding, which is the supported shape
 * `export interface Foo {}` + `export declare const Foo: Foo`.
 *
 * The bindings and the export statements are rewritten here, the references
 * by {@link renameDependencies} once they are collected.
 */
export function mergeExportAliases(
  nodes: t.ProgramStatement[],
): ExportAliasMerge | undefined {
  const inlineNames = new Set<string>()
  const locals = new Map<string, Array<{ decl: t.Node; id: t.Identifier }>>()

  for (const node of nodes) {
    const exported =
      node.type === 'ExportNamedDeclaration' && !!node.declaration
    const decl = exported ? node.declaration! : node
    if (!isNamedDeclaration(decl)) continue

    for (const id of collectDeclarationBindings(decl)) {
      if (exported) inlineNames.add(id.name)

      const bindings = locals.get(id.name)
      if (bindings) bindings.push({ decl, id })
      else locals.set(id.name, [{ decl, id }])
    }
  }
  if (!inlineNames.size) return

  const renames = new Map<string, string>()
  const targets = new Set<string>()
  let typeParamNames: Set<string> | undefined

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

      const local = nameOf(specifier.local)
      const exported = nameOf(specifier.exported)
      if (
        local === exported ||
        !inlineNames.has(exported) ||
        !locals.has(local) ||
        renames.has(local) ||
        renames.has(exported) ||
        targets.has(local)
      ) {
        continue
      }

      // a type parameter of that name would capture the renamed references
      typeParamNames ??= new Set(
        nodes.flatMap((node) => collectParams(node).map(({ name }) => name)),
      )
      if (typeParamNames.has(exported)) continue

      renames.set(local, exported)
      targets.add(exported)
    }
  }
  if (!renames.size) return

  const merged = new Set<t.Node>()
  for (const [local, exported] of renames) {
    for (const { decl, id } of locals.get(local)!) {
      id.name = exported
      merged.add(decl)
    }
  }

  for (const node of nodes) {
    const ref =
      node.type === 'ExportDefaultDeclaration'
        ? node.declaration
        : node.type === 'TSExportAssignment'
          ? node.expression
          : undefined
    if (ref?.type === 'Identifier') {
      ref.name = renames.get(ref.name) ?? ref.name
      continue
    }

    if (
      node.type !== 'ExportNamedDeclaration' ||
      node.declaration ||
      node.source
    ) {
      continue
    }

    node.specifiers = node.specifiers.filter((specifier) => {
      if (
        specifier.type !== 'ExportSpecifier' ||
        specifier.local.type !== 'Identifier'
      ) {
        return true
      }

      const local = specifier.local.name
      const renamed = renames.get(local)
      if (!renamed) return true

      if (nameOf(specifier.exported) === renamed) {
        // The merged declarations export `renamed` themselves. A local that
        // was exported inline keeps its own name as an alias instead.
        if (!inlineNames.has(local)) return false
        specifier.exported = { ...specifier.local }
      } else if (specifier.exported === specifier.local) {
        specifier.exported = { ...specifier.local }
      }
      specifier.local.name = renamed
      return true
    })
  }

  return { renames, merged }
}

/** Applies the renames of {@link mergeExportAliases} to collected references */
export function renameDependencies(
  deps: Dep[],
  params: TypeParams,
  renames: ReadonlyMap<string, string>,
): void {
  for (const dep of deps) {
    let id: t.Node = dep
    while (id.type === 'MemberExpression') id = id.object
    if (id.type !== 'Identifier') continue

    const renamed = renames.get(id.name)
    // a type parameter shadows the binding
    if (renamed && params.every(({ name }) => name !== id.name)) {
      id.name = renamed
    }
  }
}

function isTypeOnlyExport(
  node: t.ExportNamedDeclaration,
  specifier: t.ExportSpecifier,
): boolean {
  return node.exportKind === 'type' || specifier.exportKind === 'type'
}

function collectExportInfo(
  node: t.ProgramStatement,
  source: string | undefined,
  info: ModuleExports,
): void {
  if (node.type === 'ExportNamedDeclaration') {
    if (node.declaration) {
      for (const name of collectDeclarationNames(node.declaration)) {
        info.exports.set(name, false)
      }
      return
    }

    for (const specifier of node.specifiers) {
      const typeOnly = isTypeOnlyExport(node, specifier)

      const exported = nameOf(specifier.exported)
      const local = nameOf(specifier.local)
      if (source) {
        info.reExports.push({ source, local, exported, typeOnly })
      } else {
        info.exports.set(exported, typeOnly || info.typeOnlyLocals.has(local))
      }
    }
    return
  }

  if (node.type === 'ExportDefaultDeclaration') {
    info.exports.set('default', false)
    return
  }

  if (node.type !== 'ExportAllDeclaration') return

  if (node.exported) {
    info.exports.set(nameOf(node.exported), node.exportKind === 'type')
    return
  }

  info.exportAlls.push({
    source,
    rawSource: node.source.value,
    typeOnly: node.exportKind === 'type',
  })
}

async function resolveExportSource(
  context: TransformPluginContext,
  source: t.StringLiteral | null | undefined,
  importer: string,
): Promise<string | undefined> {
  if (!source) return

  const resolved = await context.resolve(source.value, importer)
  if (!resolved || resolved.external) return

  return resolved.id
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
  const typeOnlyExportAllSources = new Set<string>()

  for (const root of roots) {
    const exports = exportsByModule.get(root)
    if (exports) {
      for (const [name, typeOnly] of exports) {
        setExportTypeOnly(mergedExports, name, typeOnly)
      }
    }

    const moduleExports = moduleExportsMap.get(root)
    if (!moduleExports) continue

    for (const exportAll of moduleExports.exportAlls) {
      if (!exportAll.typeOnly || exportAll.source) continue
      typeOnlyExportAllSources.add(exportAll.rawSource)
    }
  }

  const typeOnlyNames = new Set<string>()
  const inlineNames = new Set<string>()
  for (const [name, typeOnly] of mergedExports) {
    if (typeOnly) typeOnlyNames.add(name)
    else inlineNames.add(name)
  }

  return { typeOnlyNames, typeOnlyExportAllSources, inlineNames }
}

/** Module id to every name it exports, and whether that export is type only */
export type ResolvedModuleExports = ReadonlyMap<
  string,
  ReadonlyMap<string, boolean>
>

/**
 * Resolves the exports of every module through re-exports and `export *`.
 * The result is shared by all chunks of a build and must not be mutated.
 */
export function resolveAllModuleExports(
  moduleExportsMap: Map<string, ModuleExports>,
): ResolvedModuleExports {
  const exportsByModule = new Map<string, Map<string, boolean>>()

  for (const [id, info] of moduleExportsMap) {
    exportsByModule.set(id, new Map(info.exports))
  }

  let changed = true
  while (changed) {
    changed = false

    for (const [id, info] of moduleExportsMap) {
      const exports = exportsByModule.get(id)!

      for (const reExport of info.reExports) {
        const sourceExports = reExport.source
          ? exportsByModule.get(reExport.source)
          : undefined
        const sourceTypeOnly = sourceExports?.get(reExport.local) ?? false
        if (
          setExportTypeOnly(
            exports,
            reExport.exported,
            reExport.typeOnly || sourceTypeOnly,
          )
        ) {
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
