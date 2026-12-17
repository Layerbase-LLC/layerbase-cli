import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageRoot } from '@/lib/package-root'

// The CLI version, read from package.json (the single source of truth) so no
// version string is ever hardcoded. Used for `--version`, the help header, and
// the `layerbase-cli/<version>` User-Agent on cloud API requests.
let cached: string | null = null

export function getVersion(): string {
  if (cached) return cached
  try {
    const root = packageRoot()
    if (!root) throw new Error('package.json not found')
    const pkgPath = join(root, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string }
    cached = pkg.version
  } catch {
    // Never let a missing/unreadable package.json break the CLI (e.g. the
    // spindb fallthrough path). Degrade the reported version instead.
    cached = 'unknown'
  }
  return cached
}
