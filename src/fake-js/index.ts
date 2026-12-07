import path from 'node:path'
import { b, parse, print, walk, type SourceFile } from 'yuku'
import { is } from 'yuku/utils'
import {
  filename_js_to_dts,
  RE_DTS,
  RE_DTS_MAP,
  RE_NODE_MODULES,
  RE_ROLLDOWN_RUNTIME,
  replaceTemplateName,
  resolveTemplateFn,
} from '../filename.ts'
import { EMPTY_STUB } from '../generate.ts'
import {
  collectDependencies,
  collectNamespaceMembers,
  collectParams,
} from './dependency.ts'
import {
  collectModuleExports,
  inlineExportDeclaration,
  planChunkExports,
  resolveAllModuleExports,
  type ResolvedModuleExports,
} from './exports.ts'
import {
  patchImportExport,
  patchReExport,
  patchTsNamespace,
  rewriteImportExport,
} from './patch.ts'
import {
  isRuntimeBindingVariableDeclaration,
  runtimeBindingArrayExpression,
} from './runtime-binding.ts'
import {
  collectPatternIdentifiers,
  collectReferenceDirectives,
  findDefaultExportRef,
  getIdentifierIndex,
  getIdFromTSEntityName,
  inheritNodeComments,
  isCjsDtsInputSyntax,
  isHelperImport,
  isInfer,
  isLineMapped,
  overwriteNode,
  pragmaComments,
  runtimeToTSEntityName,
} from './utils.ts'
import type { OptionsResolved } from '../options.ts'
import type {
  DeclarationInfo,
  ModuleExports,
  NamespaceMap,
  TypeParams,
} from './types.ts'
import type {
  FunctionPluginHooks,
  NormalizedOutputOptions,
  OutputBundle,
  OutputChunk,
  Plugin,
  RenderedChunk,
  SourceMapInput,
  TransformPluginContext,
  TransformResult,
} from 'rolldown'
import type * as t from 'yuku'

// input:
// export declare function x(xx: X): void

// to:            const x   = [1, () => X  ]
// after compile: const x$1 = [1, () => X$1]

// replace X with X$1
// output:
// export declare function x$1(xx: X$1): void

// Rolldown does not export the type of this argument.
type RenderChunkMeta = Parameters<FunctionPluginHooks['renderChunk']>[3]

const RE_SOURCE_MAPPING_URL = /\n?\/\/# sourceMappingURL=[^\n]*\n?$/
const RE_IMPORT_SOURCE = /\b(?:import|export)\s*(?:["'/]|\{\s*[}/])/
const RE_BARE_IMPORT = /\bimport\s*["']/
const RE_ESM_DTS = /\.d\.m?ts$/

export function createFakeJsPlugin({
  sourcemap,
  cjsDefault,
  sideEffects,
}: Pick<OptionsResolved, 'sourcemap' | 'cjsDefault' | 'sideEffects'>): Plugin {
  let declarationIdx = 0
  const declarationMap = new Map<number /* declaration id */, DeclarationInfo>()
  const commentsMap = new Map<string /* filename */, t.Comment[]>()
  const fileCommentsMap = new Map<string /* filename */, t.Comment[]>()
  const moduleExportsMap = new Map<string /* filename */, ModuleExports>()
  // Resolving the re-export graph walks every module, so it is computed once
  // and shared by all chunks instead of once per chunk, which is quadratic
  // with one chunk per module (e.g. `preserveModules`).
  let resolvedModuleExports: ResolvedModuleExports | undefined
  const warnedCjsDtsInputs = new Set<string>()

  return {
    name: 'rolldown-plugin-dts:fake-js',

    buildStart() {
      // The plugin instance lives across watch rebuilds, which transform every
      // module again, so the previous build's state is never used again.
      // Rolldown's dev engine reuses cached transforms and is not supported.
      declarationMap.clear()
      moduleExportsMap.clear()
      resolvedModuleExports = undefined
      commentsMap.clear()
      fileCommentsMap.clear()
    },

    outputOptions(options) {
      if (options.format === 'cjs' || options.format === 'commonjs') {
        throw new Error(
          '[rolldown-plugin-dts] Cannot bundle dts files with `cjs` format.',
        )
      }

      const { chunkFileNames, entryFileNames } = options
      return {
        ...options,
        sourcemap: options.sourcemap || sourcemap,
        chunkFileNames(chunk) {
          const nameTemplate = resolveTemplateFn(
            chunk.isEntry
              ? entryFileNames || '[name].js'
              : chunkFileNames || '[name]-[hash].js',
            chunk,
          )

          if (chunk.name.endsWith('.d')) {
            const renderedNameWithoutD = filename_js_to_dts(
              replaceTemplateName(nameTemplate, chunk.name.slice(0, -2)),
            )
            if (RE_DTS.test(renderedNameWithoutD)) {
              return renderedNameWithoutD
            }

            const renderedName = filename_js_to_dts(
              replaceTemplateName(nameTemplate, chunk.name),
            )
            if (RE_DTS.test(renderedName)) {
              return renderedName
            }
          }

          return nameTemplate
        },
      }
    },

    transform: {
      filter: { id: RE_DTS },
      handler: transform,
    },
    renderChunk,

    generateBundle(options, bundle) {
      for (const chunk of Object.values(bundle)) {
        // `sourcemap` is an output-wide option, so the JS sourcemap setting
        // also applies to dts chunks. When declaration maps are disabled,
        // drop the map and its `sourceMappingURL` comment from dts chunks so
        // they don't reference a file that is never emitted.
        if (
          !sourcemap &&
          chunk.type === 'chunk' &&
          RE_DTS.test(chunk.fileName)
        ) {
          chunk.code = chunk.code.replace(RE_SOURCE_MAPPING_URL, '')
          chunk.map = null
          chunk.sourcemapFileName = null
          continue
        }

        if (!RE_DTS_MAP.test(chunk.fileName)) continue

        if (sourcemap) {
          if (chunk.type === 'chunk' || typeof chunk.source !== 'string')
            continue
          const map = JSON.parse(chunk.source)
          map.sourcesContent = undefined
          chunk.source = JSON.stringify(map)
        } else {
          delete bundle[chunk.fileName]
        }
      }

      removeDtsOnlyRuntimeChunks(bundle)
    },
  }

  async function transform(
    this: TransformPluginContext,
    code: string,
    id: string,
  ): Promise<TransformResult> {
    let file: SourceFile
    try {
      file = parse(code, {
        path: id,
        lang: 'dts',
        sourceType: 'module',
        attachComments: true,
      })
    } catch (error) {
      throw new Error(
        `Failed to parse ${id}. This may be caused by a syntax error in the declaration file or a bug in the plugin. Please report this issue to https://github.com/sxzz/rolldown-plugin-dts\n${error}`,
        { cause: error },
      )
    }

    const { program } = file
    moduleExportsMap.set(id, await collectModuleExports(this, program.body, id))
    resolvedModuleExports = undefined
    const identifierMap: Record<string, number> = Object.create(null)

    if (!warnedCjsDtsInputs.has(id) && program.body.some(isCjsDtsInputSyntax)) {
      warnedCjsDtsInputs.add(id)
      this.warn(
        `${id} uses CommonJS dts syntax. ${
          RE_NODE_MODULES.test(id)
            ? `CommonJS dts modules cannot be bundled by rolldown-plugin-dts. Please mark this module as external in your Rolldown config.`
            : `rolldown-plugin-dts does not support bundling CommonJS dts input.`
        }`,
      )
    }

    const directives = collectReferenceDirectives(file.comments)
    if (directives.length) {
      commentsMap.set(id, directives)
    }

    const appendStmts: t.ProgramStatement[] = []
    const namespaceStmts: NamespaceMap = new Map()

    // Generators map different statements of `export default <expr>`: tsc and
    // tsgo only map `export default _default`, oxc only maps the declaration.
    // The former is dropped below, so a binding on a line without mappings
    // takes the position of its default export reference.
    const defaultExportRef = sourcemap
      ? findDefaultExportRef(program.body)
      : undefined
    const inputMappings = defaultExportRef
      ? this.getCombinedSourcemap().mappings
      : ''
    const getBindingRange = (binding: t.Identifier) =>
      binding.name === defaultExportRef?.name &&
      !isLineMapped(inputMappings, code, binding.start)
        ? { start: defaultExportRef.start, end: defaultExportRef.end }
        : undefined

    for (const [i, stmt] of program.body.entries()) {
      const setStmt = (stmt: t.ProgramStatement) => (program.body[i] = stmt)
      if (rewriteImportExport(stmt, setStmt, appendStmts)) {
        // The file's doc comment, e.g. `@module`, is attached to its first
        // statement. An import or export keeps no comments, so save it for
        // `renderChunk` to restore.
        if (i === 0) {
          const docComments = stmt.comments?.filter(isDocComment)
          if (docComments?.length) fileCommentsMap.set(id, docComments)
        }
        continue
      }

      const sideEffect =
        stmt.type === 'TSModuleDeclaration' && stmt.kind !== 'namespace'

      if (
        sideEffect &&
        stmt.type === 'TSModuleDeclaration' &&
        is.StringLiteral(stmt.id) &&
        stmt.id.value[0] === '.'
      ) {
        this.warn(
          `\`declare module ${JSON.stringify(stmt.id.value)}\` will be kept as-is in the output. Relative module declaration may cause unexpected issues. Found in ${id}.`,
        )
      }

      const isDefaultExport = stmt.type === 'ExportDefaultDeclaration'
      const isExportDecl =
        is.oneOf(stmt, [
          'ExportNamedDeclaration', // export let x
          'ExportDefaultDeclaration', // export default function x() {}
        ]) && !!stmt.declaration

      const decl: t.Node = isExportDecl ? stmt.declaration! : stmt
      const setDecl = isExportDecl
        ? (decl: t.VariableDeclaration) => (stmt.declaration = decl)
        : setStmt

      if (decl.type !== 'TSDeclareFunction' && !is.Declaration(decl)) {
        continue
      }

      if (
        is.oneOf(decl, [
          'TSEnumDeclaration',
          'ClassDeclaration',
          'FunctionDeclaration',
          'TSDeclareFunction',
          'TSModuleDeclaration',
          'VariableDeclaration',
        ])
      ) {
        decl.declare = true
      }

      const bindings: t.Identifier[] = []
      if (decl.type === 'VariableDeclaration') {
        // a binding pattern, e.g. `declare const [a, b]: [A, B]` emitted by
        // TypeScript 7.1, binds each of its identifiers
        bindings.push(
          ...decl.declarations.flatMap((decl) =>
            collectPatternIdentifiers(decl.id),
          ),
        )
      } else if ('id' in decl && decl.id) {
        let binding: t.Node = decl.id
        if (binding.type === 'TSQualifiedName') {
          binding = getIdFromTSEntityName(binding)
        }

        if (sideEffect) {
          binding = b.Identifier({
            name: `_${getIdentifierIndex(identifierMap, '')}`,
          })
        }

        if (binding.type !== 'Identifier') {
          throw new Error(`Unexpected ${binding.type} declaration id`)
        }

        bindings.push(binding)
      } else {
        const binding = b.Identifier({ name: 'export_default' })
        bindings.push(binding)
        ;(decl as { id?: t.Identifier }).id = binding
      }

      const params: TypeParams = collectParams(decl)
      const childrenSet = new Set<t.Node>()
      const deps = await collectDependencies(
        this,
        decl,
        id,
        namespaceStmts,
        childrenSet,
        identifierMap,
      )
      const children = Array.from(childrenSet).filter((child) =>
        bindings.every((b) => child !== b),
      )

      if (decl !== stmt) {
        decl.comments = stmt.comments
      }

      const declarationId = registerDeclaration({
        decl,
        deps,
        bindings,
        params,
        children,
        exportType: isDefaultExport
          ? 'default'
          : isExportDecl
            ? 'named'
            : undefined,
        comments: decl.comments && [...decl.comments],
      })

      const declarationIdNode = b.Literal({
        value: declarationId,
        raw: String(declarationId),
      }) as t.NumericLiteral
      const depsBody: t.ArrayExpression = b.ArrayExpression({
        elements: deps,
      })
      const depsNode: t.ArrowFunctionExpression = b.ArrowFunctionExpression({
        params: params.map(({ name }) => b.Identifier({ name })),
        body: depsBody,
        expression: true,
      })
      const memberNames = collectNamespaceMembers(decl)
      const childrenNode: t.ArrayExpression = b.ArrayExpression({
        elements: [
          ...children.map((node) =>
            b.Literal({
              value: '',
              raw: '""',
              start: node.start,
              end: node.end,
            }),
          ),
          // Namespace member names are reported as unresolved globals. They go
          // in a function of their own: reading a global directly would count
          // as a side effect, and in the deps function a type parameter of the
          // same name would capture them. Only the first `children.length`
          // elements are mapped back.
          ...(memberNames.length
            ? [
                b.ArrowFunctionExpression({
                  params: [],
                  body: b.ArrayExpression({
                    elements: memberNames.map((name) => b.Identifier({ name })),
                  }),
                  expression: true,
                }),
              ]
            : []),
        ],
      })
      const sideEffectNode: t.CallExpression | false =
        sideEffect &&
        b.CallExpression({
          callee: b.Identifier({ name: 'sideEffect' }),
          arguments: [bindings[0]],
        })
      const runtimeArrayNode = runtimeBindingArrayExpression([
        declarationIdNode,
        depsNode,
        childrenNode,
        ...(sideEffectNode ? ([sideEffectNode] as const) : ([] as const)),
      ])

      /*
      var ${binding} = [
        ${declarationId},
        (param, ...) => [dep, ...],
        ["children symbol name"],
        sideEffect()
      ]
      */
      const runtimeAssignment = b.VariableDeclaration({
        kind: 'var',
        declarations: [
          b.VariableDeclarator({
            id: b.ArrayPattern({
              elements: bindings.map((binding) => ({
                ...binding,
                ...getBindingRange(binding),
                typeAnnotation: null,
              })),
            }),
            init: runtimeArrayNode,
          }),
        ],
      })

      if (isDefaultExport) {
        // export { ${binding} as default }
        appendStmts.push(
          b.ExportNamedDeclaration({
            specifiers: [
              b.ExportSpecifier({
                local: bindings[0],
                exported: b.Identifier({ name: 'default' }),
              }),
            ],
          }),
        )
        // replace the whole statement
        setStmt(runtimeAssignment)
      } else {
        // replace declaration, keep `export`
        setDecl(runtimeAssignment)
      }
    }

    if (sideEffects) {
      // module side effect marker
      appendStmts.push(
        b.ExpressionStatement({
          expression: b.CallExpression({
            callee: b.Identifier({ name: 'sideEffect' }),
          }),
        }),
      )
    }

    program.body = [
      ...Array.from(namespaceStmts.values(), ({ stmt }) => stmt),
      ...program.body,
      ...appendStmts,
    ]

    const result = print(file, { comments: 'none', sourceMap: sourcemap })

    return {
      code: result.code,
      map: (result.map ?? null) as SourceMapInput | null,
    }
  }

  function renderChunk(
    code: string,
    chunk: RenderedChunk,
    _outputOptions: NormalizedOutputOptions,
    meta: RenderChunkMeta,
  ) {
    if (!RE_DTS.test(chunk.fileName)) {
      return
    }

    let file: SourceFile
    try {
      file = parse(code, {
        path: chunk.fileName,
        lang: 'ts',
        sourceType: 'module',
        attachComments: true,
      })
    } catch (error) {
      throw new Error(
        `Failed to parse generated code for chunk ${chunk.fileName}. This may be caused by a bug in the plugin. Please report this issue to https://github.com/sxzz/rolldown-plugin-dts\n${error}`,
        { cause: error },
      )
    }

    const { program } = file
    program.body = patchTsNamespace(program.body)
    program.body = patchReExport(program.body)

    resolvedModuleExports ??= resolveAllModuleExports(moduleExportsMap)
    const exportPlan = planChunkExports(
      chunk,
      moduleExportsMap,
      resolvedModuleExports,
      program.body,
      getDeclaration,
      cjsDefault,
    )

    function renderStatement(
      node: t.ProgramStatement,
    ): t.ProgramStatement | null | false {
      if (isHelperImport(node)) return null
      if (isRuntimeChunkImport(node, chunk, meta)) return null
      if (node.type === 'ExpressionStatement') return null

      const newNode = patchImportExport(node, exportPlan, cjsDefault)
      if (newNode || newNode === false) {
        return newNode
      }

      if (node.type !== 'VariableDeclaration') return node

      if (!isRuntimeBindingVariableDeclaration(node)) {
        return null
      }

      const decl = node.declarations[0]
      const [declarationIdNode, depsFn, children /*, ignore sideEffect */] =
        decl.init.elements

      const declarationId = declarationIdNode.value
      const declaration = getDeclaration(declarationId!)

      // `renderChunk` may run again for the same declaration, e.g. in watch
      // mode, so always start from the comments the declaration was parsed with
      declaration.decl.comments = declaration.comments && [
        ...declaration.comments,
      ]

      if (sourcemap) {
        walk(declaration.decl, {
          enter(node) {
            node.start = undefined as never
            node.end = undefined as never
          },
        })
      }

      for (const [i, id] of decl.id.elements.entries()) {
        const transformedBinding = {
          ...id,
          typeAnnotation: declaration.bindings[i].typeAnnotation,
        }
        overwriteNode(declaration.bindings[i], transformedBinding)
      }

      if (sourcemap) {
        for (const [i, declChild] of declaration.children.entries()) {
          const child = children.elements[i] as t.StringLiteral
          Object.assign(declChild, { start: child.start, end: child.end })
        }
      }

      const transformedParams = depsFn.params as t.Identifier[]
      for (const [i, transformedParam] of transformedParams.entries()) {
        const transformedName = transformedParam.name
        for (const originalTypeParam of declaration.params[i].typeParams) {
          originalTypeParam.name = transformedName
        }
      }

      const transformedDeps = (depsFn.body as t.ArrayExpression)
        .elements as t.Expression[]
      for (const [i, originalDep] of declaration.deps.entries()) {
        let transformedDep = transformedDeps[i]
        if (
          transformedDep.type === 'UnaryExpression' &&
          transformedDep.operator === 'void'
        ) {
          const undefinedDep = b.Identifier({ name: 'undefined' })
          undefinedDep.start = transformedDep.start
          undefinedDep.end = transformedDep.end
          transformedDep = undefinedDep
        } else if (isInfer(transformedDep)) {
          transformedDep.name = '__Infer'
        }

        if (originalDep.replace) {
          originalDep.replace(transformedDep)
        } else {
          Object.assign(originalDep, transformedDep)
        }
      }

      walk(declaration.decl, {
        TSTypeReference(node) {
          runtimeToTSEntityName(node.typeName)
        },
        TSTypeQuery(node) {
          runtimeToTSEntityName(node.exprName)
        },
        TSQualifiedName(node) {
          runtimeToTSEntityName(node.left)
        },
      })

      const kind = exportPlan.inlineKinds.get(declarationId!)
      const rendered = kind
        ? inlineExportDeclaration(declaration.decl, kind)
        : declaration.decl

      return inheritNodeComments(node, rendered)
    }

    const body: t.ProgramStatement[] = []
    // comments of dropped statements, e.g. the `//#endregion` in front of an
    // `export { ... }` that became empty because it was inlined
    let danglingComments: t.Comment[] = []

    for (const node of program.body) {
      const rendered = renderStatement(node)

      if (rendered === false) {
        danglingComments.push(...pragmaComments(node))
        continue
      }
      if (!rendered) continue

      if (danglingComments.length) {
        rendered.comments = [...danglingComments, ...(rendered.comments || [])]
        danglingComments = []
      }
      body.push(rendered)
    }

    const lastNode = body.at(-1)
    if (danglingComments.length && lastNode) {
      lastNode.comments = [
        ...(lastNode.comments || []),
        ...danglingComments.map((comment) => ({
          ...comment,
          position: 'after' as const,
          sameLine: false,
        })),
      ]
    }

    program.body = body

    // With `treeshake: false`, Rolldown includes its whole runtime. Inlined
    // into this chunk, its code is dropped above, but its `createRequire`
    // import would remain.
    if (chunk.moduleIds.some((id) => RE_ROLLDOWN_RUNTIME.test(id))) {
      program.body = removeRuntimeImports(program.body)
    }

    if (program.body.length === 0) {
      return { code: EMPTY_STUB, map: null }
    }

    if (needsScopeMarker(program.body)) {
      program.body.push(b.ExportNamedDeclaration({}))
    }

    // recover the entry's doc comment, but not those of the modules it inlines
    const fileComments =
      chunk.facadeModuleId && fileCommentsMap.get(chunk.facadeModuleId)
    if (fileComments) {
      program.body[0].comments ||= []
      program.body[0].comments.unshift(...fileComments)
    }

    // recover comments
    const comments = new Set<t.Comment>()
    const commentsValue = new Set<string>() // deduplicate

    for (const id of chunk.moduleIds) {
      const preserveComments = commentsMap.get(id)
      if (preserveComments) {
        preserveComments.forEach((c) => {
          const id = c.type + c.value
          if (commentsValue.has(id)) return

          commentsValue.add(id)
          comments.add(c)
        })
      }
    }
    if (comments.size) {
      program.body[0].comments ||= []
      program.body[0].comments.unshift(
        ...Array.from(comments, (c): t.Comment => ({
          ...c,
          position: 'before',
          sameLine: false,
        })),
      )
    }

    const result = print(file, { comments: 'all', sourceMap: sourcemap })

    return {
      // a chunk ending with a comment, e.g. `//#endregion`, is generated with a
      // trailing newline, which rolldown would separate from the sourcemap
      // pragma it appends by a blank line
      code: result.code.trimEnd(),
      map: (result.map ?? null) as SourceMapInput | null,
    }
  }

  function registerDeclaration(info: DeclarationInfo) {
    const declarationId = declarationIdx++
    declarationMap.set(declarationId, info)
    return declarationId
  }

  function getDeclaration(declarationId: number) {
    return declarationMap.get(declarationId)!
  }
}

function needsScopeMarker(body: t.ProgramStatement[]): boolean {
  let hasModuleStatement = false
  let hasPrivateDeclaration = false

  for (const node of body) {
    switch (node.type) {
      case 'ExportAllDeclaration':
      case 'TSExportAssignment':
        return false
      case 'ExportNamedDeclaration':
        if (!node.declaration) return false
        hasModuleStatement = true
        break
      case 'ExportDefaultDeclaration':
        if (!is.Declaration(node.declaration)) return false
        hasModuleStatement = true
        break
      case 'ImportDeclaration':
        hasModuleStatement = true
        break
      case 'TSImportEqualsDeclaration':
        hasModuleStatement ||=
          node.moduleReference.type === 'TSExternalModuleReference'
        break
      default:
        hasPrivateDeclaration ||=
          is.Declaration(node) &&
          (node.type !== 'TSModuleDeclaration' ||
            (node.kind !== 'global' && !is.StringLiteral(node.id)))
    }
  }

  // Inline exports alone do not prevent private declarations from being exported.
  return !hasModuleStatement || hasPrivateDeclaration
}

export type DeclarationResolutions = Map<string, Map<string, Set<string>>>

export function createBareImportPlugin(
  resolutions: DeclarationResolutions,
): Plugin {
  const outputs = new WeakMap<
    NormalizedOutputOptions,
    { keep: Set<string>; mixed?: boolean }
  >()
  return {
    name: 'rolldown-plugin-dts:bare-imports',
    buildStart() {
      resolutions.clear()
    },
    renderStart(options) {
      const { paths } = options
      if (options.format !== 'es' || typeof paths === 'function') return
      const prototype = paths == null ? null : Object.getPrototypeOf(paths)
      if (prototype !== null && prototype !== Object.prototype) return
      const names = Object.getOwnPropertyDescriptors(paths ?? {})
      for (const entry of Object.values(names)) {
        if (!entry.enumerable || typeof entry.value !== 'string') return
      }
      const keep = new Set<string>()
      for (const importer of this.getModuleIds()) {
        if (!RE_DTS.test(importer)) continue
        const info = this.getModuleInfo(importer)
        if (!info?.code || !RE_IMPORT_SOURCE.test(info.code)) continue
        let file: SourceFile
        try {
          file = parse(info.code, { lang: 'ts', sourceType: 'module' })
        } catch {
          return
        }
        const resolved = new Set<string>()
        for (const node of file.program.body) {
          if (!('specifiers' in node) || !node.source || node.specifiers.length)
            continue
          const ids = resolutions.get(importer)?.get(node.source.value)
          if (!ids?.size || node.attributes.length) return
          for (const id of ids) resolved.add(id)
        }
        if (!resolved.size) continue
        for (const id of info.importedIds) {
          if (this.getModuleInfo(id)?.code != null) continue
          const name = names[id]?.value ?? id
          if (!resolved.has(id) || RE_DTS.test(name)) return
          keep.add(name)
        }
      }
      outputs.set(options, { keep })
    },
    async renderChunk(code, chunk, options, { chunks }) {
      const state = outputs.get(options)
      if (
        !state ||
        !RE_ESM_DTS.test(chunk.fileName) ||
        !RE_BARE_IMPORT.test(code)
      )
        return
      state.mixed ??= Object.values(chunks).some(
        ({ fileName, moduleIds }) =>
          !RE_DTS.test(fileName) &&
          moduleIds.some(
            (id) => !RE_DTS.test(id) && !RE_ROLLDOWN_RUNTIME.test(id),
          ),
      )
      if (!state.mixed) return

      const { body } = parse(code, { lang: 'ts', sourceType: 'module' }).program
      const usedSources = new Set<string>()
      for (const node of body) {
        if (
          ((is.ImportDeclaration(node) && node.specifiers.length > 0) ||
            is.ExportNamedDeclaration(node) ||
            is.ExportAllDeclaration(node)) &&
          node.source
        )
          usedSources.add(node.source.value)
      }
      const drops = new Set<t.ProgramStatement>()
      const names = new Set<string>()
      for (const node of body) {
        if (!is.ImportDeclaration(node)) continue
        if (node.specifiers.length || node.attributes.length) continue
        const { value } = node.source
        if (state.keep.has(value)) continue
        if (value.startsWith('.') || names.has(value)) return
        if (!chunk.imports.includes(value)) continue
        names.add(value)
        // A bare import next to another statement for the same source can come from a banner or another plugin.
        if (!usedSources.has(value)) drops.add(node)
      }
      if (!drops.size) return
      const { RolldownMagicString } = await import('rolldown')
      const edit = new RolldownMagicString(code)
      for (const { start, end } of drops)
        edit.remove(start, end + Number(code[end] === '\n'))
      if (needsScopeMarker(body.filter((node) => !drops.has(node))))
        edit.trimEnd().append(edit.isEmpty() ? 'export {};' : '\nexport {};')
      const map = options.sourcemap && edit.generateMap({ hires: true })
      return { code: edit.toString(), map: map ? map.toString() : null }
    },
  }
}

/**
 * Declarations never need the Rolldown runtime, and a runtime chunk imported
 * only by declaration chunks is removed in `generateBundle`. Its helpers may
 * still be imported by name, e.g. `__name` with `keepNames`.
 */
function isRuntimeChunkImport(
  node: t.ProgramStatement,
  chunk: RenderedChunk,
  meta: RenderChunkMeta,
): boolean {
  if (node.type !== 'ImportDeclaration') return false
  const fileName = path.posix.join(
    path.posix.dirname(chunk.fileName),
    node.source.value,
  )
  const imported = meta.chunks[fileName]
  return (
    !!imported &&
    imported.moduleIds.length === 1 &&
    RE_ROLLDOWN_RUNTIME.test(imported.moduleIds[0])
  )
}

function removeRuntimeImports(
  body: t.ProgramStatement[],
): t.ProgramStatement[] {
  const isRuntimeSpecifier = (spec: t.ImportDeclarationSpecifier) =>
    spec.type === 'ImportSpecifier' &&
    spec.imported.type === 'Identifier' &&
    spec.imported.name === 'createRequire'
  const runtimeImports = body.filter(
    (node): node is t.ImportDeclaration =>
      node.type === 'ImportDeclaration' &&
      node.source.value === 'node:module' &&
      node.specifiers.some(isRuntimeSpecifier),
  )
  if (!runtimeImports.length) return body

  // Declarations may import `createRequire` themselves.
  const referenced = new Set<string>()
  for (const node of body) {
    if (runtimeImports.includes(node as t.ImportDeclaration)) continue
    walk(node, {
      enter(child) {
        if (child.type === 'Identifier') referenced.add(child.name)
      },
    })
  }

  return body.filter((node) => {
    if (!runtimeImports.includes(node as t.ImportDeclaration)) return true
    const decl = node as t.ImportDeclaration
    decl.specifiers = decl.specifiers.filter(
      (spec) => !isRuntimeSpecifier(spec) || referenced.has(spec.local.name),
    )
    return decl.specifiers.length > 0
  })
}

function removeDtsOnlyRuntimeChunks(bundle: OutputBundle): void {
  const chunks = Object.values(bundle).filter(
    (chunk): chunk is OutputChunk => chunk.type === 'chunk',
  )

  for (const chunk of chunks) {
    if (
      chunk.moduleIds.length !== 1 ||
      !RE_ROLLDOWN_RUNTIME.test(chunk.moduleIds[0])
    )
      continue

    const importers = chunks.filter((importer) =>
      importer.imports.includes(chunk.fileName),
    )
    if (
      importers.length === 0 ||
      importers.some((importer) => !RE_DTS.test(importer.fileName))
    )
      continue

    delete bundle[chunk.fileName]
    for (const importer of importers) {
      importer.imports = importer.imports.filter(
        (fileName) => fileName !== chunk.fileName,
      )
    }
  }
}

function isDocComment(comment: t.Comment): boolean {
  return (
    comment.position === 'before' &&
    comment.type === 'Block' &&
    comment.value.startsWith('*')
  )
}
