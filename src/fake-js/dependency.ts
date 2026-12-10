import { b, walk } from 'yuku'
import { is, isIdentifierName, isStrictReservedWord } from 'yuku/utils'
import {
  collectPatternIdentifiers,
  getIdentifierIndex,
  getIdFromTSEntityName,
  isReferenceId,
  isThisExpression,
  overwriteNode,
  TSEntityNameToRuntime,
} from './utils.ts'
import type { Dep, NamespaceMap, TypeParams } from './types.ts'
import type { TransformPluginContext } from 'rolldown'
import type * as t from 'yuku'

/**
 * Collects all TSTypeParameter nodes from the given node and groups them by
 * their name. One name can associate with one or more type parameters. These
 * names will be used as the parameter name in the generated JavaScript
 * dependency function.
 */
export function collectParams(node: t.Node): TypeParams {
  const typeParams: t.Identifier[] = []
  walk(node, {
    leave(node) {
      if (
        'typeParameters' in node &&
        node.typeParameters?.type === 'TSTypeParameterDeclaration'
      ) {
        typeParams.push(...node.typeParameters.params.map(({ name }) => name))
      }
    },
  })

  const paramMap = new Map<string, t.Identifier[]>()
  for (const typeParam of typeParams) {
    const name = typeParam.name
    const group = paramMap.get(name)
    if (group) {
      group.push(typeParam)
    } else {
      paramMap.set(name, [typeParam])
    }
  }

  return Array.from(paramMap, ([name, typeParams]) => ({
    name,
    typeParams,
  }))
}

/**
 * Member names of a namespace, including those of nested namespaces. Reported
 * to the bundler as unresolved globals, so no top-level binding takes a name
 * that a member would shadow.
 */
export function collectNamespaceMembers(node: t.Node): string[] {
  const names: string[] = []
  collect(node)
  return names

  function collect(node: t.Node) {
    if (
      node.type !== 'TSModuleDeclaration' ||
      node.kind === 'global' ||
      is.StringLiteral(node.id) ||
      node.body?.type !== 'TSModuleBlock'
    ) {
      return
    }

    for (const stmt of node.body.body) {
      const decl =
        stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt
      if (decl?.type === 'VariableDeclaration') {
        for (const { id } of decl.declarations) {
          for (const { name } of collectPatternIdentifiers(id)) add(name)
        }
      } else if (decl && 'id' in decl && decl.id?.type === 'Identifier') {
        add(decl.id.name)
      }
      if (decl) collect(decl)
    }
  }

  function add(name: string) {
    // A reserved word cannot be referenced in module code, and the bundler never
    // picks one for a top-level binding, so there is nothing to reserve.
    if (!isStrictReservedWord(name, true)) names.push(name)
  }
}

/** Aliases bound inside a namespace must not become references to module imports. */
export function collectLocalImportEquals(
  program: t.Program,
): WeakSet<t.TSImportEqualsDeclaration> {
  const members = new Map<string, Set<string>>()
  const privateNamespaces = new WeakMap<t.TSModuleDeclaration, string>()
  let blockIndex = 0
  const path: string[] = []
  const scopes: Set<string>[] = []
  const depths: number[] = []
  const pending: {
    node: t.TSImportEqualsDeclaration
    scopes: Set<string>[]
  }[] = []

  walk(program, {
    enter(node) {
      if (node.type === 'TSModuleDeclaration') {
        const parts =
          node.kind === 'global' ? ['#global'] : namespaceParts(node.id)
        parts[0] = privateNamespaces.get(node) ?? parts[0]!
        const block = blockIndex++
        depths.push(parts.length)
        for (const [index, part] of parts.entries()) {
          if (index > 0) {
            scopes.at(-1)!.add(part)
            scopes.at(-2)!.add(part)
          }
          path.push(part)
          const key = path.join('.')
          let names = members.get(key)
          if (!names) members.set(key, (names = new Set()))
          // Imports without export remain private to this namespace block.
          scopes.push(new Set(), names)
        }
        const local = scopes.at(-2)!
        const shared = scopes.at(-1)!
        if (node.body?.type === 'TSModuleBlock') {
          const statements = node.body.body
          const hasExportList = statements.some(
            (statement) =>
              statement.type === 'ExportNamedDeclaration' &&
              !statement.declaration,
          )
          const exportedNames = new Set<string>()
          for (const statement of statements) {
            if (
              statement.type !== 'ExportNamedDeclaration' ||
              statement.exportKind === 'type'
            )
              continue
            for (const specifier of statement.specifiers) {
              if (
                specifier.type === 'ExportSpecifier' &&
                specifier.exportKind !== 'type' &&
                specifier.local.type === 'Identifier' &&
                specifier.local.name ===
                  (is.StringLiteral(specifier.exported)
                    ? specifier.exported.value
                    : specifier.exported.name)
              ) {
                exportedNames.add(specifier.local.name)
              }
            }
          }
          for (const statement of statements) {
            const declaration =
              statement.type === 'ExportNamedDeclaration'
                ? statement.declaration
                : statement
            if (declaration?.type === 'ImportDeclaration') {
              for (const specifier of declaration.specifiers) {
                local.add(specifier.local.name)
              }
              continue
            }
            // Type aliases and interfaces do not bind the namespace space.
            if (
              !declaration ||
              !is.oneOf(declaration, [
                'TSEnumDeclaration',
                'TSModuleDeclaration',
                'TSImportEqualsDeclaration',
              ])
            )
              continue
            if (is.StringLiteral(declaration.id)) continue
            const root = getIdFromTSEntityName(declaration.id)
            if (root.type !== 'Identifier') continue
            local.add(root.name)
            if (
              statement.type === 'ExportNamedDeclaration' ||
              (declaration.type !== 'TSImportEqualsDeclaration' &&
                !hasExportList)
            ) {
              shared.add(root.name)
            } else if (
              declaration.type === 'TSModuleDeclaration' &&
              !exportedNames.has(root.name)
            ) {
              // Private child namespaces merge only within the enclosing block.
              privateNamespaces.set(declaration, `#block:${block}:${root.name}`)
            }
          }
          for (const statement of statements) {
            if (
              statement.type !== 'ExportNamedDeclaration' ||
              statement.exportKind === 'type'
            )
              continue
            for (const specifier of statement.specifiers) {
              if (
                specifier.type === 'ExportSpecifier' &&
                specifier.exportKind !== 'type' &&
                specifier.local.type === 'Identifier' &&
                local.has(specifier.local.name)
              ) {
                shared.add(
                  is.StringLiteral(specifier.exported)
                    ? specifier.exported.value
                    : specifier.exported.name,
                )
              }
            }
          }
        }
      } else if (
        node.type === 'TSImportEqualsDeclaration' &&
        node.moduleReference.type !== 'TSExternalModuleReference'
      ) {
        pending.push({ node, scopes: [...scopes] })
      }
    },
    leave(node) {
      if (node.type !== 'TSModuleDeclaration') {
        return
      }

      const count = depths.pop()!
      path.length -= count
      scopes.length -= count * 2
    },
  })

  const local = new WeakSet<t.TSImportEqualsDeclaration>()
  for (const { node, scopes } of pending) {
    if (node.moduleReference.type === 'TSExternalModuleReference') continue
    const root = getIdFromTSEntityName(node.moduleReference)
    if (
      root.type === 'Identifier' &&
      scopes.some((names) => names.has(root.name))
    ) {
      local.add(node)
    }
  }
  return local
}

function namespaceParts(id: t.TSModuleDeclaration['id']): string[] {
  if (id.type === 'TSQualifiedName') {
    return [
      ...namespaceParts(id.left as t.TSModuleDeclaration['id']),
      id.right.name,
    ]
  }
  return [
    is.StringLiteral(id) ? `#module:${JSON.stringify(id.value)}` : id.name,
  ]
}

export async function collectDependencies(
  context: TransformPluginContext,
  node: t.Node,
  importer: string,
  namespaceStmts: NamespaceMap,
  children: Set<t.Node>,
  identifierMap: Record<string, number>,
  localImportEquals: WeakSet<t.TSImportEqualsDeclaration>,
): Promise<Dep[]> {
  const bundledImports = await resolveImportTypes(context, node, importer)
  const deps = new Set<Dep>()
  const seen = new Set<t.Node>()

  const inferredStack: string[][] = []
  let currentInferred = new Set<string>()
  function isInferred(node: t.Node): boolean {
    return node.type === 'Identifier' && currentInferred.has(node.name)
  }

  walk(node, {
    enter(node) {
      if (node.type !== 'TSConditionalType') return

      const inferred = collectInferredNames(node.extendsType)
      inferredStack.push(inferred)
    },
    leave(node, ctx) {
      const { parent } = ctx

      // handle infer scope
      if (node.type === 'TSConditionalType') {
        inferredStack.pop()
      } else if (parent?.type === 'TSConditionalType') {
        const trueBranch = parent.trueType === node
        currentInferred = new Set<string>(
          (trueBranch ? inferredStack : inferredStack.slice(0, -1)).flat(),
        )
      } else {
        currentInferred = new Set<string>()
      }

      if (node.type === 'ExportNamedDeclaration') {
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ExportSpecifier') {
            addDependency(specifier.local)
          }
        }
      } else if (node.type === 'TSInterfaceDeclaration' && node.extends) {
        for (const heritage of node.extends || []) {
          addDependency(heritage.expression)
        }
      } else if (node.type === 'ClassDeclaration') {
        if (node.superClass) addDependency(node.superClass)
        if (node.implements) {
          for (const implement of node.implements) {
            addDependency(implement.expression)
          }
        }
      } else if (
        is.oneOf(node, [
          'Property',
          'PropertyDefinition',
          'TSAbstractPropertyDefinition',
          'MethodDefinition',
          'TSAbstractMethodDefinition',
          'TSPropertySignature',
          'TSMethodSignature',
        ])
      ) {
        if (node.computed && isReferenceId(node.key)) {
          addDependency(node.key)
        }
        if (
          'value' in node &&
          parent?.type !== 'ObjectPattern' &&
          isReferenceId(node.value)
        ) {
          addDependency(node.value)
        }
      } else {
        switch (node.type) {
          case 'TSImportEqualsDeclaration': {
            if (
              node.moduleReference.type !== 'TSExternalModuleReference' &&
              !localImportEquals.has(node)
            ) {
              // Unlike enums, classes and type-only declarations cannot be the
              // bare RHS of an import-equals alias. Keep qualified targets as
              // members of the bundled namespace rather than flattening them.
              addDependency(getIdFromTSEntityName(node.moduleReference))
            }
            break
          }
          case 'TSTypeReference': {
            addDependency(TSEntityNameToRuntime(node.typeName))
            break
          }
          case 'TSQualifiedName': {
            // A qualified name inside one of these parents is resolved there as
            // a whole (`ns.A` as a member of `ns`); adding its leftmost
            // identifier as well would keep the entire namespace.
            if (
              parent &&
              is.oneOf(parent, [
                'TSTypeReference',
                'TSTypeQuery',
                'TSQualifiedName',
                'TSImportType',
                'TSImportEqualsDeclaration',
              ])
            )
              break
            addDependency(getIdFromTSEntityName(node.left))
            break
          }
          case 'TSTypeQuery': {
            if (seen.has(node.exprName)) return
            if (node.exprName.type === 'TSImportType') break

            addDependency(TSEntityNameToRuntime(node.exprName))

            break
          }
          case 'TSImportType': {
            seen.add(node)
            const { source, qualifier } = node
            if (!bundledImports.has(source.value)) break

            const dep = importNamespace(
              node,
              qualifier,
              source,
              namespaceStmts,
              identifierMap,
            )
            if (dep) addDependency(dep)
            break
          }
        }
      }

      if (parent && !deps.has(node as Dep) && isChildSymbol(node, parent)) {
        children.add(node)
      }
    },
  })

  return Array.from(deps)

  function addDependency(node: Dep) {
    if (isThisExpression(node) || isInferred(node)) return
    deps.add(node)
  }
}

async function resolveImportTypes(
  context: TransformPluginContext,
  node: t.Node,
  importer: string,
): Promise<Set<string>> {
  const sources = new Set<string>()
  walk(node, {
    TSImportType(node) {
      sources.add(node.source.value)
    },
  })

  const bundled = new Set<string>()
  await Promise.all(
    Array.from(sources, async (source) => {
      const resolved = await context.resolve(source, importer)
      if (resolved && !resolved.external) bundled.add(source)
    }),
  )
  return bundled
}

function importNamespace(
  node: t.TSImportType,
  imported: t.TSTypeName | null | undefined,
  source: t.StringLiteral,
  namespaceStmts: NamespaceMap,
  identifierMap: Record<string, number>,
): Dep | undefined {
  const sourceText = source.value.replaceAll(/\W/g, '_')
  // Use original source if it's already a valid identifier,
  // otherwise use formatted text with index.
  const localName = `_$${
    isIdentifierName(source.value)
      ? source.value
      : `${sourceText}${getIdentifierIndex(identifierMap, sourceText)}`
  }`
  let local: t.Identifier | t.TSQualifiedName = b.Identifier({
    name: localName,
  })

  if (namespaceStmts.has(source.value)) {
    local = namespaceStmts.get(source.value)!.local
  } else {
    // prepend: import * as ${local} from ${source}
    namespaceStmts.set(source.value, {
      stmt: b.ImportDeclaration({
        specifiers: [b.ImportNamespaceSpecifier({ local })],
        source,
      }),
      local,
    })
  }

  if (imported) {
    const importedLeft = getIdFromTSEntityName(imported)
    if (
      imported.type === 'ThisExpression' ||
      importedLeft.type === 'ThisExpression'
    ) {
      throw new Error('Cannot import `this` from module.')
    }
    overwriteNode(
      importedLeft,
      b.TSQualifiedName({ left: local, right: { ...importedLeft } }),
    )
    local = imported
  }

  let replacement: t.Node = node
  if (node.typeArguments) {
    overwriteNode(
      node,
      b.TSTypeReference({ typeName: local, typeArguments: node.typeArguments }),
    )
    replacement = local
  } else {
    overwriteNode(node, local)
  }

  const dep: Dep = {
    ...TSEntityNameToRuntime(local),
    replace(newNode) {
      overwriteNode(replacement, newNode)
    },
  }
  return dep
}

function isChildSymbol(node: t.Node, parent: t.Node) {
  if (node.type === 'Identifier') return true
  if (
    is.oneOf(parent, ['TSPropertySignature', 'TSMethodSignature']) &&
    parent.key === node
  )
    return true

  return false
}

function collectInferredNames(node: t.Node) {
  const inferred: string[] = []
  walk(node, {
    TSInferType(node) {
      inferred.push(node.typeParameter.name.name)
    },
  })
  return inferred
}
