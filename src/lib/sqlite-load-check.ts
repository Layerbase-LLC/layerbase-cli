import type { CloudDatabase } from '@/lib/cloud-api'

// SpinDB 0.83 is the first that loads a SQLite file into libSQL. An unreadable
// version counts as able: the import checks it again.
export function loadsSqliteFile(version: string | null): boolean {
  const parts = /^(\d+)\.(\d+)\./.exec(version ?? '')
  return !parts || Number(parts[1]) > 0 || Number(parts[2]) >= 83
}

// The id of a database to update before a new one can load a SQLite file, or
// null when the create should go ahead.
//
// A new database shares its software with the running ones it is placed beside,
// and which ones those are is only known after the create. So this answers only
// when every running database it could join is too old. A stopped one does not
// count: the software is updated on its own while none of them runs. Nor does
// one another account owns.
export async function findUpdateBeforeCreate(options: {
  databases: CloudDatabase[]
  // What `--server` or the team default names. Null when neither is known.
  server: string | null
  readVersion: (id: string) => Promise<string | null>
}): Promise<string | null> {
  const { databases, server, readVersion } = options
  if (!server) return null
  const pool = server === 'shared' ? 'shared' : 'dedicated'
  let outdated: string | null = null
  for (const database of databases) {
    if (database.status !== 'running' || database.access === 'member') continue
    // Without a pool it is unknown whether the new one could join it.
    if (!database.serverPool) return null
    if (database.serverPool !== pool) continue
    if (loadsSqliteFile(await readVersion(database.id))) return null
    outdated ??= database.id
  }
  return outdated
}
