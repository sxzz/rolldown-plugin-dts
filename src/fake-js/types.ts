import type * as t from 'yuku'

export type Dep = t.Expression & { replace?: (newNode: t.Node) => void }

/**
 * A collection of type parameters grouped by parameter name
 */
export type TypeParams = Array<{
  name: string
  typeParams: t.Identifier[]
}>

export interface DeclarationInfo {
  decl: t.Declaration
  bindings: t.Identifier[]
  params: TypeParams
  deps: Dep[]
  children: t.Node[]
  /** How the declaration was exported in the source file, if it was */
  exportType?: InlineExportKind
  /** The comments attached to the declaration, as parsed */
  comments?: t.Comment[]
  /** Set on a `declare module '...'` that augments a bundled module */
  augmentation?: ModuleAugmentation
}

/** The declaration that binds a top-level name of a module */
export interface LocalDeclaration {
  declarationId: number
  /** Index of the name in the declaration's bindings */
  index: number
}

export interface ModuleAugmentation {
  /** The module specifier as written */
  specifier: string
  raw?: string
  /** The resolved id of the augmented module */
  target: string
  /** The module the augmentation is declared in */
  importer: string
}

export interface ModuleExports {
  /** Names the module exports itself, i.e. not re-exported from a source */
  exports: Map<string, ExportBinding>
  /** Imports of the local bindings in `exports`, which do not declare them */
  imports: Map<string /* local */, ImportedBinding>
  reExports: ReExportInfo[]
  exportAlls: ExportAllInfo[]
}

export interface ExportBinding {
  typeOnly: boolean
  /**
   * The local binding it exports, unset for `export * as ns from '...'` and
   * `export default <expression>`
   */
  local?: string
}

export interface ImportedBinding {
  /** Resolved id, unset when external or unresolved */
  source?: string
  /** `default`, `*` for a namespace, or the imported name */
  imported: string
}

export interface ReExportInfo {
  source?: string
  local: string
  exported: string
  typeOnly: boolean
}

export interface ExportAllInfo {
  source?: string
  rawSource: string
  typeOnly: boolean
}

export interface ChunkExportPlan {
  /** Names the chunk exports as types only, `export type { x }` */
  typeOnlyNames: Set<string>
  typeOnlyExportAllSources: Set<string>
  /** Declaration id to the `export` form the declaration gets back */
  inlineKinds: Map<number, InlineExportKind>
  /** Whether `export = x` may still be emitted for the `cjsDefault` option */
  allowExportAssignment: boolean
}

export type NamespaceMap = Map<
  string,
  {
    stmt: t.ProgramStatement
    local: t.Identifier | t.TSQualifiedName
  }
>

/** How a declaration was exported in its source file */
export type InlineExportKind = 'named' | 'default'
