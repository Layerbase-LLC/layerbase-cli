import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decideConfirmation } from '@/lib/confirm'
import { buildSpindbSpawn } from '@/lib/run-spindb'
import {
  classifySource,
  deriveDatabaseName,
  isDuckdbHeader,
  isSqliteHeader,
  localDatabaseFile,
  localSqlitePath,
  mapTargetEngine,
  parseSqliteTarget,
  sanitizeDatabaseName,
  sourceEngineVersion,
} from '@/lib/promote-source'
import { findUpdateBeforeCreate } from '@/lib/sqlite-load-check'
import type { FileProbe, SpindbInstance } from '@/lib/promote-source'

// ─── Fixtures ───────────────────────────────────────────────────────────────

function header(bytes: string, offset = 0): Buffer {
  const buffer = Buffer.alloc(16)
  buffer.write(bytes, offset, 'latin1')
  return buffer
}

const SQLITE_HEADER = header('SQLite format 3')
const DUCKDB_HEADER = header('DUCK', 8)
const GARBAGE_HEADER = header('not a database')

function fileProbe(headerBytes: Buffer | null): FileProbe {
  return { exists: true, isDirectory: false, header: headerBytes }
}

const DIRECTORY_PROBE: FileProbe = {
  exists: true,
  isDirectory: true,
  header: null,
}

const INSTANCES: SpindbInstance[] = [
  { name: 'my-local-pg', engine: 'postgresql', version: '17.7.0' },
  { name: 'cache', engine: 'redis' },
  { name: 'notes', engine: 'sqlite' },
  { name: 'legacy-mongo', engine: 'mongodb' },
  { name: 'crdb', engine: 'cockroachdb' },
  { name: 'surreal', engine: 'surrealdb' },
  { name: 'vectors', engine: 'qdrant' },
  { name: 'edge', engine: 'libsql' },
]

function classify(options: {
  ref: string
  from?: string
  probe?: FileProbe | null
}) {
  return classifySource({
    ref: options.ref,
    from: options.from,
    probe: options.probe ?? null,
    instances: INSTANCES,
  })
}

// ─── Magic bytes ────────────────────────────────────────────────────────────

test('headers: recognizes a real SQLite file header', () => {
  assert.equal(isSqliteHeader(SQLITE_HEADER), true)
  assert.equal(isSqliteHeader(GARBAGE_HEADER), false)
  assert.equal(isSqliteHeader(null), false)
  assert.equal(isSqliteHeader(Buffer.from('SQLite')), false)
})

test('headers: recognizes DUCK at bytes 8-11, not at byte 0', () => {
  assert.equal(isDuckdbHeader(DUCKDB_HEADER), true)
  assert.equal(isDuckdbHeader(header('DUCK')), false)
  assert.equal(isDuckdbHeader(null), false)
})

// ─── Source detection ───────────────────────────────────────────────────────

test('detect: a .db file with a SQLite header is a sqlite source', () => {
  const result = classify({ ref: './app.db', probe: fileProbe(SQLITE_HEADER) })
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.source, {
    kind: 'sqlite',
    path: './app.db',
  })
})

test('detect: the header wins over a lying extension', () => {
  const result = classify({
    ref: './app.db',
    probe: fileProbe(DUCKDB_HEADER),
  })
  assert.equal(result.ok && result.source.kind, 'duckdb')
})

test('detect: a .sqlite file without the magic bytes is refused, not guessed', () => {
  const result = classify({
    ref: './app.sqlite',
    probe: fileProbe(GARBAGE_HEADER),
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /not a SQLite database file/)
})

test('detect: a .duckdb file without DUCK is refused', () => {
  const result = classify({
    ref: './analytics.duckdb',
    probe: fileProbe(GARBAGE_HEADER),
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /not a DuckDB database file/)
})

test('detect: a .sql file is a Postgres-dialect dump', () => {
  const result = classify({
    ref: './dump.sql',
    probe: fileProbe(Buffer.from('-- PostgreSQL database dump')),
  })
  assert.equal(result.ok && result.source.kind, 'sql-dump')
})

test('detect: an unknown extension is ambiguous and refused', () => {
  const result = classify({
    ref: './data.bin',
    probe: fileProbe(GARBAGE_HEADER),
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /Cannot tell what kind/)
  assert.match(!result.ok ? result.error : '', /--from/)
})

test('detect: a bare name matching a spindb container is that container', () => {
  const result = classify({ ref: 'my-local-pg' })
  assert.equal(result.ok, true)
  assert.equal(result.ok && result.source.kind, 'spindb')
  assert.equal(
    result.ok && result.source.kind === 'spindb'
      ? result.source.instance.engine
      : '',
    'postgresql',
  )
})

test('detect: a bare name matching nothing names both possibilities', () => {
  const result = classify({ ref: 'nope' })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /neither a file on disk nor/)
})

test('detect: a missing path is refused', () => {
  const result = classify({ ref: './missing.db', probe: null })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /No such file or directory/)
})

test('detect: a directory prints the pgDump recipe instead of guessing', () => {
  const result = classify({ ref: './pgdata', probe: DIRECTORY_PROBE })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /PGlite data directories/)
  assert.match(!result.ok ? result.error : '', /pgDump/)
})

test('detect: --from pglite on a data dir refuses with the recipe', () => {
  const result = classify({
    ref: './pgdata',
    from: 'pglite',
    probe: DIRECTORY_PROBE,
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /not supported yet/)
})

test('detect: --from pglite on a .sql dump is accepted', () => {
  const result = classify({
    ref: './dump.sql',
    from: 'pglite',
    probe: fileProbe(Buffer.from('--')),
  })
  assert.equal(result.ok && result.source.kind, 'sql-dump')
})

test('detect: --from spindb resolves a container even with a file-ish name', () => {
  const result = classify({ ref: 'notes', from: 'spindb' })
  assert.equal(result.ok && result.source.kind, 'spindb')
})

test('detect: an unknown --from value is refused', () => {
  const result = classify({ ref: './app.db', from: 'mysql-dump' })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /Unknown --from/)
})

// ─── Target mapping ─────────────────────────────────────────────────────────

function targetFor(source: Parameters<typeof mapTargetEngine>[0]['source']) {
  return mapTargetEngine({ source, sqliteTarget: 'libsql' })
}

test('target: a SQLite file goes to libSQL, or to pgsqlite when asked', () => {
  const source = { kind: 'sqlite', path: './app.db' } as const
  assert.deepEqual(targetFor(source), { ok: true, engine: 'libsql' })
  assert.deepEqual(mapTargetEngine({ source, sqliteTarget: 'pgsqlite' }), {
    ok: true,
    engine: 'sqlite',
  })
})

test('target: DuckDB maps to DuckDB and SQL dumps map to PostgreSQL', () => {
  assert.deepEqual(targetFor({ kind: 'duckdb', path: './a.duckdb' }), {
    ok: true,
    engine: 'duckdb',
  })
  assert.deepEqual(targetFor({ kind: 'sql-dump', path: './dump.sql' }), {
    ok: true,
    engine: 'postgresql',
  })
})

test('target: a spindb container maps to the same cloud engine', () => {
  assert.deepEqual(
    targetFor({ kind: 'spindb', instance: INSTANCES[0] as SpindbInstance }),
    { ok: true, engine: 'postgresql' },
  )
  assert.deepEqual(
    targetFor({ kind: 'spindb', instance: INSTANCES[1] as SpindbInstance }),
    { ok: true, engine: 'redis' },
  )
})

test('target: a spindb SQLite container follows the same sqlite target rule', () => {
  const instance = INSTANCES[2] as SpindbInstance
  const source = { kind: 'spindb', instance } as const
  assert.deepEqual(targetFor(source), { ok: true, engine: 'libsql' })
  assert.deepEqual(mapTargetEngine({ source, sqliteTarget: 'pgsqlite' }), {
    ok: true,
    engine: 'sqlite',
  })
})

test('target: MongoDB is refused with the licensing reason and FerretDB', () => {
  const result = targetFor({
    kind: 'spindb',
    instance: INSTANCES[3] as SpindbInstance,
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /SSPL/)
  assert.match(!result.ok ? result.error : '', /FerretDB/)
})

test('target: CockroachDB is refused and points at PostgreSQL', () => {
  const result = targetFor({
    kind: 'spindb',
    instance: INSTANCES[4] as SpindbInstance,
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /desktop-only/)
  assert.match(!result.ok ? result.error : '', /PostgreSQL/)
})

test('target: SurrealDB is refused and says there is no cloud equivalent', () => {
  const result = targetFor({
    kind: 'spindb',
    instance: INSTANCES[5] as SpindbInstance,
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /no SurrealDB/)
})

test('target: an engine with no restorable local dump format is refused', () => {
  const result = targetFor({
    kind: 'spindb',
    instance: INSTANCES[6] as SpindbInstance,
  })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /does not support qdrant/)
  assert.match(!result.ok ? result.error : '', /lbase migrate/)
})

test('target: a local libsql container uploads the SQLite file inside it', () => {
  const instance = INSTANCES[7] as SpindbInstance
  const source = { kind: 'spindb', instance } as const
  assert.deepEqual(targetFor(source), { ok: true, engine: 'libsql' })
  assert.deepEqual(mapTargetEngine({ source, sqliteTarget: 'pgsqlite' }), {
    ok: true,
    engine: 'sqlite',
  })
  const file = localDatabaseFile(source)
  assert.equal(file?.engine, 'sqlite')
  assert.match(
    file?.path ?? '',
    /containers.libsql.edge.data.data\.db.dbs.default.data$/,
  )
})

test('target flag: parses both values and rejects anything else', () => {
  assert.deepEqual(parseSqliteTarget(undefined), {
    ok: true,
    target: 'libsql',
  })
  assert.deepEqual(parseSqliteTarget('PGSQLITE'), {
    ok: true,
    target: 'pgsqlite',
  })
  assert.equal(parseSqliteTarget('postgres').ok, false)
})

// ─── Naming ─────────────────────────────────────────────────────────────────

test('name: derives from the file basename without its extension', () => {
  assert.equal(
    deriveDatabaseName({
      source: { kind: 'sqlite', path: './data/App DB.db' },
    }),
    'app-db',
  )
})

test('name: derives from the container name, and --name wins', () => {
  const source = {
    kind: 'spindb' as const,
    instance: INSTANCES[0] as SpindbInstance,
  }
  assert.equal(deriveDatabaseName({ source }), 'my-local-pg')
  assert.equal(deriveDatabaseName({ source, explicit: 'Prod_DB' }), 'prod-db')
})

test('name: sanitizes to a safe slug and never returns an empty name', () => {
  assert.equal(sanitizeDatabaseName('___'), 'promoted-db')
  assert.equal(sanitizeDatabaseName('9lives'), 'db-9lives')
  assert.equal(sanitizeDatabaseName('a'.repeat(80)).length, 40)
  assert.equal(sanitizeDatabaseName('My App!!'), 'my-app')
})

// ─── Source version ─────────────────────────────────────────────────────────

test('version: a spindb container carries the version it is running', () => {
  const source = {
    kind: 'spindb',
    instance: INSTANCES[0] as SpindbInstance,
  } as const
  assert.equal(sourceEngineVersion(source, 'postgresql'), '17.7.0')
})

test('version: a SQLite version is never sent for a libSQL database', () => {
  const source = {
    kind: 'spindb',
    instance: { name: 'notes', engine: 'sqlite', version: '3.51.2' },
  } as const
  assert.equal(sourceEngineVersion(source, 'libsql'), undefined)
})

test('version: a file source has none, and neither does a versionless container', () => {
  // Nothing to resolve against the cloud catalog, so promote keeps the cloud
  // default and stays quiet about it.
  assert.equal(
    sourceEngineVersion({ kind: 'sqlite', path: './app.db' }, 'libsql'),
    undefined,
  )
  assert.equal(
    sourceEngineVersion({ kind: 'sql-dump', path: './dump.sql' }, 'postgresql'),
    undefined,
  )
  assert.equal(
    sourceEngineVersion(
      {
        kind: 'spindb',
        instance: { name: 'cache', engine: 'redis' },
      },
      'redis',
    ),
    undefined,
  )
  assert.equal(
    sourceEngineVersion(
      {
        kind: 'spindb',
        instance: { name: 'blank', engine: 'redis', version: '  ' },
      },
      'redis',
    ),
    undefined,
  )
})

// ─── Confirmation ───────────────────────────────────────────────────────────

test('confirm: --yes proceeds in both interactive and non-interactive runs', () => {
  assert.equal(decideConfirmation({ yes: true, interactive: true }), 'proceed')
  assert.equal(decideConfirmation({ yes: true, interactive: false }), 'proceed')
})

test('confirm: an interactive run without --yes is prompted', () => {
  assert.equal(decideConfirmation({ yes: false, interactive: true }), 'prompt')
})

test('confirm: a non-interactive run without --yes REFUSES (no TTY, or --json)', () => {
  // The billable case: a piped or --json promote must never create a cloud
  // database just because there is nobody to prompt.
  assert.equal(decideConfirmation({ yes: false, interactive: false }), 'refuse')
})

// ─── spindb spawn ───────────────────────────────────────────────────────────

test('spawn: passes argv through untouched off Windows, with no shell', () => {
  const invocation = buildSpindbSpawn({
    command: '/usr/local/bin/spindb',
    args: ['backup', 'my db', '--output', '/tmp/out dir; rm -rf /'],
    platform: 'linux',
  })
  assert.equal(invocation.command, '/usr/local/bin/spindb')
  assert.deepEqual(invocation.args, [
    'backup',
    'my db',
    '--output',
    '/tmp/out dir; rm -rf /',
  ])
  assert.equal(invocation.windowsVerbatimArguments, false)
})

test('spawn: a resolved Windows .exe is spawned directly', () => {
  const invocation = buildSpindbSpawn({
    command: 'C:\\bin\\spindb.exe',
    args: ['list', '--json'],
    platform: 'win32',
  })
  assert.equal(invocation.command, 'C:\\bin\\spindb.exe')
  assert.deepEqual(invocation.args, ['list', '--json'])
  assert.equal(invocation.windowsVerbatimArguments, false)
})

test('spawn: a Windows batch shim goes through cmd.exe with every argument quoted', () => {
  const invocation = buildSpindbSpawn({
    command: 'C:\\Program Files\\nodejs\\spindb.cmd',
    args: ['backup', 'my db', '--output', 'C:\\out dir & echo pwned'],
    platform: 'win32',
    comSpec: 'C:\\Windows\\system32\\cmd.exe',
  })
  assert.equal(invocation.command, 'C:\\Windows\\system32\\cmd.exe')
  assert.equal(invocation.windowsVerbatimArguments, true)
  assert.deepEqual(invocation.args, [
    '/d',
    '/s',
    '/c',
    '""C:\\Program Files\\nodejs\\spindb.cmd" "backup" "my db" "--output" ' +
      '"C:\\out dir & echo pwned""',
  ])
})

test('spawn: run-spindb never passes shell to spawn', () => {
  // The invariant this whole helper exists for: with `shell: true` an argument
  // containing a space or a metacharacter would be re-split or interpreted.
  const source = readFileSync(
    new URL('../src/lib/run-spindb.ts', import.meta.url),
    'utf8',
  )
  const code = source
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n')
  assert.equal(/\bshell\s*:/.test(code), false)
})

// ─── Update check before the create ─────────────────────────────────────────

const OLD = '0.82.6'
const NEW = '0.83.0'

function findOutdated(options: {
  server?: string | null
  databases: Array<{
    id: string
    status?: string
    pool?: string | null
    access?: string
    version: string | null
  }>
}): Promise<string | null> {
  const { databases, server = 'shared' } = options
  return findUpdateBeforeCreate({
    databases: databases.map(
      ({ id, status = 'running', pool = 'shared', access }) => ({
        ...{ id, name: id, engine: 'postgresql' },
        ...{ status, serverPool: pool, access },
      }),
    ),
    server,
    readVersion: async (id) =>
      databases.find((database) => database.id === id)?.version ?? null,
  })
}

test('update check: names a database only when every running one is too old', async () => {
  const a = { id: 'a', version: OLD }
  assert.equal(await findOutdated({ databases: [a] }), 'a')
  assert.equal(
    await findOutdated({ databases: [a, { id: 'b', version: NEW }] }),
    null,
  )
  assert.equal(
    await findOutdated({ databases: [a, { id: 'b', version: null }] }),
    null,
  )
})

test('update check: anything it cannot be sure of lets the create go ahead', async () => {
  const a = { id: 'a', version: OLD }
  assert.equal(await findOutdated({ databases: [] }), null)
  assert.equal(await findOutdated({ databases: [a], server: null }), null)
  assert.equal(await findOutdated({ databases: [a], server: 'my-box' }), null)
  assert.equal(
    await findOutdated({ databases: [{ ...a, status: 'hibernated' }] }),
    null,
  )
  assert.equal(await findOutdated({ databases: [{ ...a, pool: null }] }), null)
  assert.equal(
    await findOutdated({ databases: [{ ...a, access: 'member' }] }),
    null,
  )
  assert.equal(
    await findOutdated({
      databases: [{ ...a, pool: 'dedicated' }],
      server: 'my-box',
    }),
    'a',
  )
})

test('snippet path: the real file, and none for a local libSQL server', () => {
  assert.equal(
    localSqlitePath({ kind: 'sqlite', path: './app.db' }),
    './app.db',
  )
  const container = (engine: string) => ({
    kind: 'spindb' as const,
    instance: { name: 'x', engine, database: '/data/x.db' },
  })
  assert.equal(localSqlitePath(container('sqlite')), '/data/x.db')
  assert.equal(localSqlitePath(container('libsql')), null)
})
