import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync as Database } from 'node:sqlite'
import { detectSnapshotTools, snapshotDatabaseFile } from '@/lib/file-snapshot'
import { localDatabaseFile } from '@/lib/promote-source'

// Missing on Node 20, which the CLI supports.
const sqlite = await import('node:sqlite').catch(() => null)
const noSqlite = !sqlite && 'this Node has no node:sqlite'

function openDatabase(path: string): Database {
  assert.ok(sqlite)
  return new sqlite.DatabaseSync(path)
}

const NO_TOOLS = { node: null, sqlite3: null }

let dir: string
let out: string
let open: Database[] = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'layerbase-snapshot-test-'))
  // A quote in the path: sqlite3 dot-commands cannot take one.
  out = join(dir, "out'dir")
  mkdirSync(out)
})

afterEach(() => {
  for (const db of open) db.close()
  open = []
  rmSync(dir, { recursive: true, force: true })
})

// A database an app still has open, with 100 committed rows only in the -wal.
function liveWalDatabase(): string {
  const path = join(dir, 'app.db')
  const db = openDatabase(path)
  open.push(db)
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY)')
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.exec(
    'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) INSERT INTO t SELECT i FROM n',
  )
  return path
}

function countRows(path: string): unknown {
  const db = openDatabase(path)
  try {
    return db.prepare('SELECT count(*) AS n FROM t').get()?.n
  } finally {
    db.close()
  }
}

for (const name of ['node', 'sqlite3'] as const) {
  const missing =
    name === 'sqlite3'
      ? spawnSync('sqlite3', ['--version']).status !== 0 &&
        'sqlite3 is not installed'
      : !detectSnapshotTools().node && 'this Node has no sqlite.backup'
  test(
    `${name} snapshot includes rows still in the WAL`,
    {
      skip: noSqlite || missing,
    },
    async () => {
      const path = liveWalDatabase()
      const tools = { ...NO_TOOLS, [name]: detectSnapshotTools()[name] }
      const snapshot = await snapshotDatabaseFile({
        path,
        engine: 'sqlite',
        outputDir: out,
        tools,
      })
      assert.notEqual(snapshot, path)
      assert.equal(countRows(snapshot), 100)
    },
  )
}

test(
  'refuses an incomplete SQLite file when no snapshot can be made',
  { skip: noSqlite },
  async () => {
    const path = liveWalDatabase()
    await assert.rejects(
      snapshotDatabaseFile({
        path,
        engine: 'sqlite',
        outputDir: out,
        tools: NO_TOOLS,
      }),
      /could lose data/,
    )
  },
)

test(
  'uploads a private copy when the file is complete and no snapshot can be made',
  { skip: noSqlite },
  async () => {
    const path = join(dir, 'plain.db')
    const db = openDatabase(path)
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)')
    db.close()
    const copy = await snapshotDatabaseFile({
      path,
      engine: 'sqlite',
      outputDir: out,
      tools: NO_TOOLS,
    })
    assert.notEqual(copy, path)
    assert.equal(countRows(copy), 0)
  },
)

// Every journal mode here changes the main file directly, so the journal says
// whether that file is complete.
for (const [state, sql, complete] of [
  ['a finished PERSIST journal', '', true],
  ['an unfinished transaction', 'PRAGMA cache_size = 5; BEGIN;', false],
] as const) {
  test(
    `${complete ? 'accepts' : 'refuses'} ${state} when no snapshot can be made`,
    { skip: noSqlite },
    async () => {
      const path = join(dir, 'journal.db')
      const db = openDatabase(path)
      open.push(db)
      db.exec(
        `PRAGMA journal_mode = PERSIST; CREATE TABLE t (x); INSERT INTO t VALUES (1); ${sql}
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO t SELECT hex(randomblob(200)) FROM n`,
      )
      assert.ok(statSync(`${path}-journal`).size > 0)
      const snapshot = snapshotDatabaseFile({
        path,
        engine: 'sqlite',
        outputDir: out,
        tools: NO_TOOLS,
      })
      if (complete) assert.equal(countRows(await snapshot), 2001)
      else await assert.rejects(snapshot, /could lose data/)
    },
  )
}

test('refuses a DuckDB file with a write-ahead log beside it', async () => {
  const path = join(dir, 'a.duckdb')
  writeFileSync(path, 'x')
  const snapshot = () =>
    snapshotDatabaseFile({ path, engine: 'duckdb', outputDir: out })
  assert.notEqual(await snapshot(), path)
  writeFileSync(`${path}.wal`, 'x')
  await assert.rejects(snapshot(), /could lose data/)
})

test('a file-based spindb container resolves to its own file', () => {
  const instance = { name: 'notes', engine: 'sqlite', database: '/tmp/n.db' }
  assert.deepEqual(localDatabaseFile({ kind: 'spindb', instance }), {
    path: '/tmp/n.db',
    engine: 'sqlite',
  })
  assert.equal(
    localDatabaseFile({
      kind: 'spindb',
      instance: { name: 'pg', engine: 'postgresql', database: 'app' },
    }),
    null,
  )
})
