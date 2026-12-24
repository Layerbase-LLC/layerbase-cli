import { execFile } from 'node:child_process'
import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { devNull } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const SNAPSHOT_TIMEOUT_MS = 10 * 60_000

export type FileEngine = 'sqlite' | 'duckdb'

// `method` is null when that tool is not available on this machine.
export type SnapshotTools = {
  node: ((source: string, target: string) => Promise<void>) | null
  sqlite3: ((source: string, target: string) => Promise<void>) | null
}

function hasContent(path: string): boolean {
  return existsSync(path) && statSync(path).size > 0
}

// With journal_mode=PERSIST a commit zeroes the journal's header and leaves the
// file. SQLite itself takes a zero first byte to mean there is nothing to roll
// back. It is also zero early in a transaction, before the database file changes.
function hasActiveJournal(path: string): boolean {
  if (!hasContent(path)) return false
  const first = Buffer.alloc(1)
  try {
    const file = openSync(path, 'r')
    try {
      readSync(file, first, 0, 1, 0)
    } finally {
      closeSync(file)
    }
  } catch (error) {
    // Deleted since the size check: a transaction has just ended, so the
    // database was in use while it was copied.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
  return first[0] !== 0
}

// Files the engine keeps beside the database while committed data (or a
// transaction to roll back) is not yet in the main file. SQLite and DuckDB name
// them after the REAL file, so a symlinked path has to be resolved first.
export function pendingSidecar(options: {
  path: string
  engine: FileEngine
}): string | null {
  const real = realpathSync(options.path)
  const wal = options.engine === 'sqlite' ? `${real}-wal` : `${real}.wal`
  if (hasContent(wal)) return wal
  const journal = `${real}-journal`
  if (options.engine === 'sqlite' && hasActiveJournal(journal)) return journal
  return null
}

function fileState(path: string): string {
  const { size, mtimeNs } = statSync(path, { bigint: true })
  return `${size}:${mtimeNs}`
}

// Node prints an ExperimentalWarning the first time node:sqlite loads. It says
// nothing useful to someone promoting a database, so drop that one warning.
function loadNodeSqlite(): typeof import('node:sqlite') | null {
  if (typeof process.getBuiltinModule !== 'function') return null
  const original = process.emitWarning
  process.emitWarning = (() => {}) as typeof process.emitWarning
  try {
    return process.getBuiltinModule('node:sqlite') ?? null
  } catch {
    return null
  } finally {
    process.emitWarning = original
  }
}

export function detectSnapshotTools(): SnapshotTools {
  const sqlite = loadNodeSqlite()
  return {
    // `backup` arrived after the module itself (Node 22.16 / 23.8).
    node:
      sqlite && typeof sqlite.backup === 'function'
        ? async (source, target) => {
            const db = new sqlite.DatabaseSync(source, { readOnly: true })
            try {
              // All pages in one step: a backup taken in batches starts over
              // whenever another process writes, so a busy app could stall it.
              await sqlite.backup(db, target, { rate: 2 ** 31 - 1 })
            } finally {
              db.close()
            }
          }
        : null,
    sqlite3: async (source, target) => {
      await execFileAsync(
        'sqlite3',
        // An empty init file, because ~/.sqliterc can open another database.
        // Dot-commands have their own quoting rules, so run in the target folder
        // and pass only the plain file name we chose.
        // The open read transaction pins one version of the data: without it the
        // backup starts over whenever another process writes, and can stall.
        // sqlite_master, because the name sqlite_schema needs SQLite 3.33.
        [
          '-init',
          devNull,
          '-readonly',
          source,
          'BEGIN; SELECT count(*) FROM sqlite_master;',
          `.backup ${basename(target)}`,
        ],
        { cwd: dirname(target), timeout: SNAPSHOT_TIMEOUT_MS },
      )
    },
  }
}

// Returns the file to upload for a local database file, always a copy in
// `outputDir`: a consistent snapshot when a tool can make one, otherwise a plain
// copy, and only when the original is known to be complete.
//
// A SQLite app in WAL mode (the usual choice for a web app) keeps committed
// rows in `app.db-wal` until a checkpoint, so uploading `app.db` alone silently
// loses them. SQLite's backup API reads both, page for page, while the app keeps
// running. The source is only ever opened read-only.
export async function snapshotDatabaseFile(options: {
  path: string
  engine: FileEngine
  outputDir: string
  tools?: SnapshotTools
}): Promise<string> {
  const { engine, outputDir } = options
  const source = resolve(options.path)

  if (engine === 'sqlite') {
    const tools = options.tools ?? detectSnapshotTools()
    const attempts = [tools.node, tools.sqlite3]
    for (const [index, attempt] of attempts.entries()) {
      if (!attempt) continue
      // A failed attempt can leave a partial file, so each gets its own name.
      const target = join(outputDir, `snapshot-${index}.sqlite`)
      try {
        await attempt(source, target)
        if (hasContent(target)) return target
      } catch {
        // Fall through to the next tool, then to the completeness check.
      }
    }
  }

  // No snapshot tool worked. Upload a private copy rather than the original,
  // which an app could still write to while the cloud database is created, and
  // only when nothing was pending or written while it was copied.
  const before = fileState(source)
  const copy = join(outputDir, `copy${extname(source)}`)
  await copyFile(source, copy)
  const pending = pendingSidecar({ path: source, engine })
  if (!pending && fileState(source) === before) return copy

  const fix =
    engine === 'sqlite'
      ? 'Install the sqlite3 command-line tool or use Node 22.16 or newer, ' +
        'then try again. Stopping the app that has the database open usually ' +
        'works too.'
      : 'Close the app that has the database open, or run CHECKPOINT in it, ' +
        'then try again.'
  const reason = pending
    ? `has changes that are still in ${pending}`
    : 'was being written to while it was copied'
  throw new Error(
    `${source} ${reason}, so uploading it now could lose data. ` +
      `Nothing was uploaded. ${fix}`,
  )
}
