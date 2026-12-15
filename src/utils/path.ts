import path from 'node:path'

/** Converts Windows path separators to `/`, as TypeScript uses them. */
export function normalizePath(file: string): string {
  return file.replaceAll('\\', '/')
}

/** Whether a module specifier is a file path rather than a package name. */
export function isFilePath(id: string): boolean {
  return id[0] === '.' || path.isAbsolute(id)
}
