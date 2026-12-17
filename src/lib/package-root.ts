import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The directory holding layerbase's own package.json. Found by walking up from
// this module, so it works from src/lib (dev) and from the single bundled
// dist/cli.js (published) alike, without assuming how deep the file sits.
let cached: string | null | undefined

export function packageRoot(): string | null {
  if (cached !== undefined) return cached
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const candidate = join(dir, 'package.json')
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as {
          name?: string
        }
        if (pkg.name === 'layerbase') return (cached = dir)
      } catch {
        // Unreadable package.json: keep walking up.
      }
    }
    const parent = dirname(dir)
    if (parent === dir) return (cached = null)
    dir = parent
  }
}
