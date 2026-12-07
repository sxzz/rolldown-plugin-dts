import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createDebug } from 'obug'
import { parseSync, Visitor } from 'rolldown/utils'
import {
  filename_dts_to,
  filename_js_to_dts,
  filename_to_dts,
  RE_CSS,
  RE_DTS,
  RE_JS,
  RE_JSON,
  RE_NODE_MODULES,
  RE_ROLLDOWN_RUNTIME,
  RE_TS,
} from './filename.ts'
import { createEntryMatcher } from './generate.ts'
import { createGenerator } from './generator/index.ts'
import { createDtsPathResolver } from './resolver.ts'
import { normalizePath } from './utils/path.ts'
import type { LanguageContext } from './custom-language.ts'
import type { OptionsResolved } from './options.ts'
import type {
  NormalizedOutputOptions,
  OutputChunk,
  Plugin,
  PluginContext,
  SourceMapInput,
} from 'rolldown'

const debug = createDebug('rolldown-plugin-dts:unbundled')

const RE_SOURCE_MAPPING_URL = /\n?\/\/# sourceMappingURL=[^\n]*\n?$/
const RE_DTS_JS_CHUNK = /\.d(\.[cm]?jsx?)$/

interface UnbundledSource {
  code: string
  jsFile: boolean
  isDts: boolean
}

interface EmitItem {
  id: string
  dtsFileName: string
}

interface SpecifierSpan {
  value: string
  start: number
  end: number
}

export function createUnbundledDtsPlugin(
  options: Pick<
    OptionsResolved,
    | 'generator'
    | 'entry'
    | 'cwd'
    | 'tsconfig'
    | 'tsconfigRaw'
    | 'resolver'
    | 'oxc'
    | 'dtsOnly'
    | 'languageContext'
    | 'tsc'
    | 'tsgo'
    | 'tsrs'
    | 'emitJs'
    | 'sourcemap'
    | 'typecheck'
  >,
): Plugin {
  const {
    entry,
    cwd,
    tsconfigRaw,
    dtsOnly,
    languageContext,
    tsc,
    emitJs,
    sourcemap,
  } = options
  const entryMatcher = createEntryMatcher(entry)
  const resolveRawDtsPath = createDtsPathResolver(options)
  const hasTsconfigPaths =
    !!tsconfigRaw.compilerOptions?.paths &&
    Object.keys(tsconfigRaw.compilerOptions.paths).length > 0

  // Kept across watch rebuilds because cached modules may not re-run transform;
  // individual changed files are evicted in `watchChange`.
  const dtsSources = new Map<string, UnbundledSource>()
  let entryIds: string[] = []
  let disposed = true
  let loadSource: PluginContext['load']

  const declarationGenerator = createGenerator(
    options,
    () => (tsc.eager ? undefined : entryIds),
    async (id) => {
      const normId = path.normalize(id)
      try {
        await loadSource({ id, resolveDependencies: false })
      } catch {
        // When emitting in `generateBundle`, the module graph is frozen; fall back to disk.
      }
      const source = await ensureSource(normId)
      if (source && !source.isDts) {
        declarationGenerator.addFile?.(source.code, normId)
      }
    },
  )

  async function ensureSource(
    normId: string,
  ): Promise<UnbundledSource | undefined> {
    let source = dtsSources.get(normId)
    if (source) return source

    const code = await readFile(normId, 'utf8').catch(() => undefined)
    if (code === undefined) return undefined

    const isDts = RE_DTS.test(normId)
    const jsFile = !isDts && RE_JS.test(normId)
    source = { code, jsFile, isDts }
    dtsSources.set(normId, source)
    if (!isDts) {
      declarationGenerator.addFile?.(code, normId)
    }
    return source
  }

  async function disposeGenerator() {
    if (disposed) return
    disposed = true
    await declarationGenerator.dispose?.()
  }

  return {
    name: 'rolldown-plugin-dts:unbundled',

    async buildStart() {
      loadSource = this.load.bind(this)
      entryIds = []
      await declarationGenerator.init?.()
      disposed = false
    },

    transform: {
      order: 'pre',
      filter: {
        id: {
          include: [
            RE_JS,
            RE_TS,
            RE_JSON,
            ...(dtsOnly ? [RE_DTS] : []),
            ...languageContext.patterns,
          ],
          exclude: [
            ...(dtsOnly ? [] : [RE_DTS]),
            RE_NODE_MODULES,
            RE_ROLLDOWN_RUNTIME,
          ],
        },
      },
      handler(code, id) {
        const isDts = RE_DTS.test(id)
        const jsFile = !isDts && RE_JS.test(id)
        if (!isDts && jsFile && !emitJs) return

        const normId = path.normalize(id)
        dtsSources.set(normId, { code, jsFile, isDts })
        if (!isDts) {
          declarationGenerator.addFile?.(code, normId)
        }
        debug('register unbundled dts source: %s', normId)
      },
    },

    async generateBundle(outputOptions, bundle) {
      const outputChunks = Object.values(bundle).filter(
        (item): item is OutputChunk => item.type === 'chunk',
      )

      const chunkDtsBySource = new Map<string, string>()
      const chunkDtsNames = new Map<OutputChunk, string>()
      for (const chunk of outputChunks) {
        if (!chunk.facadeModuleId) continue
        const normId = path.normalize(chunk.facadeModuleId)
        const dtsFileName = resolveDtsFileName(chunk, outputOptions, dtsOnly)
        chunkDtsNames.set(chunk, dtsFileName)
        if (!chunkDtsBySource.has(normId)) {
          chunkDtsBySource.set(normId, dtsFileName)
        }
      }

      const queuedBySource = new Map<string, string>()
      const queuedFileNames = new Set<string>()
      const queue: EmitItem[] = []

      for (const chunk of outputChunks) {
        if (!chunk.facadeModuleId) continue
        const normId = path.normalize(chunk.facadeModuleId)
        if (!dtsSources.has(normId)) continue
        if (
          entryMatcher &&
          (!chunk.isEntry || !entryMatcher(path.relative(cwd, normId)))
        ) {
          continue
        }

        const dtsFileName = chunkDtsNames.get(chunk)!
        if (queuedFileNames.has(dtsFileName)) continue
        queuedFileNames.add(dtsFileName)
        if (!queuedBySource.has(normId)) {
          queuedBySource.set(normId, dtsFileName)
        }
        queue.push({ id: normId, dtsFileName })
      }

      entryIds = queue
        .filter((item) => !dtsSources.get(item.id)?.isDts)
        .map((item) => item.id)

      if (dtsOnly) {
        for (const chunk of outputChunks) {
          delete bundle[chunk.fileName]
          if (chunk.sourcemapFileName) {
            delete bundle[chunk.sourcemapFileName]
          }
        }
      }

      const outputDir = outputOptions.dir
        ? path.resolve(cwd, outputOptions.dir)
        : outputOptions.file
          ? path.dirname(path.resolve(cwd, outputOptions.file))
          : cwd
      const resolveCache = new Map<string, Promise<string | null>>()

      // Multi-output builds invoke `generateBundle` once per output after
      // the previous pass disposed the generator; re-initialize for this pass.
      if (disposed) {
        await declarationGenerator.init?.()
        disposed = false
        for (const [id, source] of dtsSources) {
          if (!source.isDts) {
            declarationGenerator.addFile?.(source.code, id)
          }
        }
      }

      try {
        while (queue.length > 0) {
          const batch = queue.splice(0)
          const nextQueue: EmitItem[] = []

          const settled = await Promise.allSettled(
            batch.map((item) => processItem(this, item, nextQueue)),
          )
          const rejected = settled.find((r) => r.status === 'rejected')
          if (rejected) {
            throw rejected.reason
          }

          queue.push(...nextQueue)
        }
      } finally {
        await disposeGenerator()
      }

      async function processItem(
        ctx: PluginContext,
        item: EmitItem,
        nextQueue: EmitItem[],
      ): Promise<void> {
        const emitted = await emitDeclaration(ctx, item)
        if (!emitted) return

        let code = await rewriteSpecifiers(ctx, emitted.code, item, nextQueue)
        code = code.replace(RE_SOURCE_MAPPING_URL, '')

        if (sourcemap && emitted.map) {
          const normalizedMap = normalizeSourceMap(
            emitted.map,
            item.id,
            item.dtsFileName,
            outputDir,
          )
          if (normalizedMap) {
            const mapFileName = `${item.dtsFileName}.map`
            code = `${code}\n//# sourceMappingURL=${path.posix.basename(mapFileName)}`
            ctx.emitFile({
              type: 'asset',
              fileName: mapFileName,
              source: JSON.stringify(normalizedMap),
            })
          }
        }

        ctx.emitFile({
          type: 'asset',
          fileName: item.dtsFileName,
          source: code,
        })
      }

      async function emitDeclaration(
        ctx: PluginContext,
        item: EmitItem,
      ): Promise<{ code: string; map?: SourceMapInput } | undefined> {
        const source = await ensureSource(item.id)
        if (!source) return undefined

        if (source.isDts) {
          return { code: source.code }
        }

        if (source.jsFile) {
          const existingDtsId = filename_to_dts(item.id, languageContext)
          const existingCode = await readFile(existingDtsId, 'utf8').catch(
            () => undefined,
          )
          if (existingCode !== undefined) {
            debug(
              'dts file already exists for %s, reusing %s',
              item.id,
              existingDtsId,
            )
            return { code: existingCode }
          }
        }

        debug('generate unbundled dts %s from %s', item.dtsFileName, item.id)
        const result = await declarationGenerator.emit(source.code, item.id)
        if (result.error) {
          return ctx.error(result.error)
        }

        return {
          code: result.code || '',
          map: result.map,
        }
      }

      function resolveCached(
        specifier: string,
        importer: string,
      ): Promise<string | null> {
        const key = `${importer}\0${specifier}`
        let pending = resolveCache.get(key)
        if (!pending) {
          pending = resolveRawDtsPath(specifier, importer)
          resolveCache.set(key, pending)
        }
        return pending
      }

      function ensureQueued(
        ctx: PluginContext,
        resolvedId: string,
        referrer: EmitItem,
        dtsExt: string,
        nextQueue: EmitItem[],
      ): string | undefined {
        const normId = path.normalize(resolvedId)
        const existing = queuedBySource.get(normId)
        if (existing) return existing

        let targetDts = chunkDtsBySource.get(normId)
        if (!targetDts && RE_DTS.test(normId)) {
          // If the resolver returned an adjacent `.d.ts` for a JS chunk, match
          // the JS chunk's emitted name/extension.
          targetDts = chunkDtsBySource.get(filename_dts_to(normId, 'js'))
        }
        if (!targetDts) {
          targetDts = computeSiblingDtsFileName(
            referrer.id,
            referrer.dtsFileName,
            normId,
            dtsExt,
            languageContext,
          )
        }

        if (!targetDts) {
          ctx.warn(
            `Cannot emit unbundled declaration for "${normId}" referenced by "${referrer.id}" because its output path escapes the output directory. Enable \`output.preserveModules\` or adjust \`preserveModulesRoot\`.`,
          )
          return undefined
        }

        queuedBySource.set(normId, targetDts)
        if (!queuedFileNames.has(targetDts)) {
          queuedFileNames.add(targetDts)
          nextQueue.push({ id: normId, dtsFileName: targetDts })
        }
        return targetDts
      }

      async function rewriteSpecifiers(
        ctx: PluginContext,
        code: string,
        item: EmitItem,
        nextQueue: EmitItem[],
      ): Promise<string> {
        const spans = collectSpecifiers(
          item.dtsFileName,
          code,
          hasTsconfigPaths,
        )
        if (spans.length === 0) return code

        const dtsExt = RE_DTS.exec(item.dtsFileName)?.[0] || '.d.ts'
        const replacements: Array<{
          start: number
          end: number
          value: string
        }> = []

        for (const span of spans) {
          if (RE_CSS.test(span.value)) continue

          const resolved = await resolveCached(span.value, item.id)
          if (!resolved || RE_NODE_MODULES.test(resolved)) continue

          const targetDts = ensureQueued(ctx, resolved, item, dtsExt, nextQueue)
          if (!targetDts) continue

          const targetJs = filename_dts_to(targetDts, 'js')
          let rel = path.posix.relative(
            path.posix.dirname(item.dtsFileName),
            targetJs,
          )
          if (!rel.startsWith('.')) {
            rel = `./${rel}`
          }

          if (rel !== span.value) {
            replacements.push({
              start: span.start,
              end: span.end,
              value: rel,
            })
          }
        }

        if (replacements.length === 0) return code

        replacements.sort((a, b) => b.start - a.start)
        let result = code
        for (const { start, end, value } of replacements) {
          const quote = result[start]
          result = `${result.slice(0, start)}${quote}${value}${quote}${result.slice(end)}`
        }
        return result
      }
    },

    async buildEnd(error) {
      if (error) {
        await disposeGenerator()
      }
    },

    async closeBundle() {
      await disposeGenerator()
    },

    watchChange(id) {
      dtsSources.delete(path.normalize(id))
      declarationGenerator.invalidate?.(id)
    },
  }
}

function resolveDtsFileName(
  chunk: OutputChunk,
  outputOptions: NormalizedOutputOptions,
  dtsOnly: boolean,
): string {
  if (dtsOnly && RE_DTS.test(chunk.fileName)) {
    return chunk.fileName
  }

  // Strip the `.d` segment Rolldown keeps on chunks originating from `.d.ts`
  // inputs (e.g. `types.d.js` -> `types.js`) so we emit `types.d.ts`, not
  // `types.d.d.ts`.
  const baseFileName =
    chunk.facadeModuleId && RE_DTS.test(chunk.facadeModuleId)
      ? chunk.fileName.replace(RE_DTS_JS_CHUNK, '$1')
      : chunk.fileName

  const nameOption = chunk.isEntry
    ? outputOptions.entryFileNames
    : outputOptions.chunkFileNames
  if (typeof nameOption === 'function') {
    const rawName = chunk.name.endsWith('.d')
      ? chunk.name.slice(0, -2)
      : chunk.name
    const template = nameOption({
      name: `${rawName}.d`,
      isEntry: chunk.isEntry,
      isDynamicEntry: chunk.isDynamicEntry,
      facadeModuleId: chunk.facadeModuleId,
      moduleIds: chunk.moduleIds,
      exports: chunk.exports,
    })
    const dtsExtMatch = RE_DTS.exec(template)
    if (dtsExtMatch && RE_JS.test(baseFileName)) {
      return baseFileName.replace(RE_JS, dtsExtMatch[0])
    }
  }

  const dtsName = filename_js_to_dts(baseFileName)
  if (RE_DTS.test(dtsName)) {
    return dtsName
  }
  return filename_to_dts(baseFileName)
}

function collectSpecifiers(
  dtsFileName: string,
  code: string,
  includeBare: boolean,
): SpecifierSpan[] {
  const parsed = parseSync(dtsFileName, code, {
    lang: 'dts',
    sourceType: 'module',
  })

  const spans: SpecifierSpan[] = []
  const seenStarts = new Set<number>()
  const add = (req: { value: string; start: number; end: number }) => {
    if (
      (!includeBare && !req.value.startsWith('.')) ||
      seenStarts.has(req.start)
    )
      return
    seenStarts.add(req.start)
    spans.push({ value: req.value, start: req.start, end: req.end })
  }

  for (const imp of parsed.module.staticImports) {
    add(imp.moduleRequest)
  }

  for (const exp of parsed.module.staticExports) {
    for (const entry of exp.entries) {
      if (entry.moduleRequest) add(entry.moduleRequest)
    }
  }

  if (code.includes('import(')) {
    new Visitor({
      TSImportType(node) {
        add(node.source)
      },
    }).visit(parsed.program)
  }

  return spans
}

function computeSiblingDtsFileName(
  fromSourceId: string,
  fromDtsFileName: string,
  toSourceId: string,
  dtsExt: string,
  languageContext: LanguageContext,
): string | undefined {
  const mappedTo = languageContext.toTsFilename(toSourceId)
  const relSource = normalizePath(
    path.relative(path.dirname(fromSourceId), mappedTo),
  )
  const relDts = filename_to_dts(relSource).replace(RE_DTS, dtsExt)
  const joined = path.posix.join(path.posix.dirname(fromDtsFileName), relDts)
  if (
    joined.startsWith('../') ||
    joined === '..' ||
    path.posix.isAbsolute(joined)
  ) {
    return undefined
  }
  return joined
}

function normalizeSourceMap(
  rawMap: SourceMapInput,
  sourceId: string,
  dtsFileName: string,
  outputDir: string,
): Record<string, any> | undefined {
  const parsed =
    typeof rawMap === 'string'
      ? (JSON.parse(rawMap) as Record<string, any>)
      : rawMap && typeof rawMap === 'object'
        ? { ...rawMap }
        : undefined
  if (!parsed) return undefined

  const dtsDir = path.dirname(path.resolve(outputDir, dtsFileName))
  const sourceBaseDir = parsed.sourceRoot
    ? path.resolve(path.dirname(sourceId), parsed.sourceRoot)
    : path.dirname(sourceId)
  parsed.file = path.posix.basename(dtsFileName)
  parsed.sourceRoot = undefined
  parsed.sourcesContent = undefined

  if (Array.isArray(parsed.sources)) {
    parsed.sources = parsed.sources.map((src: string | null) => {
      if (!src) return src
      const abs = path.isAbsolute(src) ? src : path.resolve(sourceBaseDir, src)
      return normalizePath(path.relative(dtsDir, abs))
    })
  }

  return parsed
}
