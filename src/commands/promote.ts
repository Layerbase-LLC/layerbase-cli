import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  CloudApiError,
  createDatabase,
  getConnectionInfo,
  getSpindbVersion,
  listDatabases,
  listEngines,
  listServerOptions,
  resolveApiKey,
} from '@/lib/cloud-api'
import type { CreateDatabaseResult, CreateSource } from '@/lib/cloud-api'
import {
  dashboardUrl,
  RUNNING_TIMEOUT_MS,
  waitForRunning,
} from '@/lib/cloud-provision'
import { captureSpindb, parseLastJson } from '@/lib/run-spindb'
import { confirm, decideConfirmation } from '@/lib/confirm'
import { createWithCapacityConsent } from '@/lib/capacity-risk'
import { askCapacityRisk } from '@/ui/capacity-risk-prompt'
import { forOutput, reportError, writeJson } from '@/lib/cli-output'
import { formatBytes, uploadAndImport } from '@/commands/import'
import { snapshotDatabaseFile } from '@/lib/file-snapshot'
import {
  findUpdateBeforeCreate,
  loadsSqliteFile,
} from '@/lib/sqlite-load-check'
import { writeEnvAssignment, type EnvWriteAction } from '@/lib/env-file'
import {
  isUnignoredByGit,
  LIBSQL_ENV_FILE,
  libsqlEnvRefusal,
  writeLibsqlEnv,
} from '@/lib/libsql-env'
import {
  classifySource,
  deriveDatabaseName,
  describeSource,
  localDatabaseFile,
  localSqlitePath,
  mapTargetEngine,
  parseSqliteTarget,
  probePath,
  sourceEngineVersion,
} from '@/lib/promote-source'
import type { SpindbInstance } from '@/lib/promote-source'
import {
  creatableVersions,
  isUnsupportedVersionMessage,
  parseSupportedVersionsFromError,
  promoteVersionLine,
  resolvePromoteVersion,
  versionMajor,
} from '@/lib/engine-versions'
import type { CommandFlags } from '@/ui/app'

// Free-tier posture of a promoted database (plan decision: promoted databases
// get plain free-tier rules, nothing special).
// The cloud's import limit. It only answers with the real number once a target
// database exists, which is too late to refuse without leaving an empty one.
const MAX_IMPORT_BYTES = 100 * 1024 * 1024
// These engines restore by copying the file instead of running it as SQL.
const MAX_FILE_IMPORT_BYTES = 1024 * 1024 * 1024

function maxImportBytes(engine: string): number {
  return ['sqlite', 'libsql', 'duckdb'].includes(engine)
    ? MAX_FILE_IMPORT_BYTES
    : MAX_IMPORT_BYTES
}

const WHAT_HAPPENS_NEXT =
  'Free tier: it sleeps after 15 minutes idle (30 for MySQL and MariaDB) and wakes on your next connection.'

async function listSpindbInstances(): Promise<SpindbInstance[]> {
  // --no-scan: without it spindb scans the cwd for stray database files and can
  // prompt, which would hang a non-interactive promote.
  const result = await captureSpindb(['list', '--json', '--no-scan'])
  if (result.code !== 0) return []
  try {
    const parsed: unknown = JSON.parse(result.stdout.trim())
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (row): row is SpindbInstance =>
        typeof row === 'object' &&
        row !== null &&
        typeof (row as { name?: unknown }).name === 'string' &&
        typeof (row as { engine?: unknown }).engine === 'string',
    )
  } catch {
    return []
  }
}

// Ask spindb for a dump of one of its containers. `-n` is not cosmetic: spindb
// 0.59.0 builds its default backup filename out of the container's `database`
// value, which for file-based engines is an absolute path, and the resulting
// copy target does not exist.
async function backupSpindbInstance(options: {
  instance: SpindbInstance
  outputDir: string
}): Promise<string> {
  const { instance, outputDir } = options
  const result = await captureSpindb([
    'backup',
    instance.name,
    '--output',
    outputDir,
    '--name',
    'promote',
    '--json',
  ])
  const payload = parseLastJson(result.stdout) ?? parseLastJson(result.stderr)
  const path = payload && typeof payload.path === 'string' ? payload.path : ''
  if (result.code !== 0 || !path) {
    const detail =
      (payload && typeof payload.error === 'string' && payload.error) ||
      result.stderr.trim() ||
      `spindb backup exited ${result.code}`
    throw new Error(
      `Could not back up local container "${instance.name}": ${detail}\n` +
        `Run \`spindb backup ${instance.name}\` yourself, then promote the ` +
        'resulting file.',
    )
  }
  return path
}

// What version the new cloud database should run, worked out BEFORE it is
// created so the user reads it in the same breath as the confirmation.
type VersionPlan = {
  // The identifier to send. Undefined leaves the choice to the cloud, which is
  // what promote did unconditionally before this existed.
  version?: string
  // The one line to print before creating, when the cloud version is not the
  // local one.
  line?: string
  // True when no offer list could be read for this engine. The create then
  // falls back to the cloud default and promote reports what it actually got
  // rather than pretending it chose.
  unresolved: boolean
  // The catalog's display name for the engine ('PostgreSQL'), or the slug.
  engineLabel: string
}

// Resolve the local version against what the cloud will actually create.
//
// Best-effort by design, and this is where the CLI parts company with the
// desktop app: the desktop stops the promote on an unreadable catalog because
// it can show the user a dialog, while a promote that works today must not
// start failing here over a catalog request. An unreadable catalog sends no
// version (the pre-existing behavior) and is reported after the create.
async function planCloudVersion(options: {
  engine: string
  localVersion?: string
}): Promise<VersionPlan> {
  const { engine, localVersion } = options
  // A source with no version of its own (a bare .sqlite/.duckdb file, a SQL
  // dump) has nothing to resolve: keep the cloud default and stay quiet.
  if (!localVersion) return { unresolved: false, engineLabel: engine }

  let entry
  try {
    const engines = await listEngines()
    entry = engines.find(
      (candidate) =>
        candidate.id === engine &&
        candidate.status === 'supported' &&
        candidate.hostedServiceAllowed,
    )
  } catch {
    return { unresolved: true, engineLabel: engine }
  }

  const engineLabel = entry?.name || engine
  const supportedVersions = entry?.supportedVersions ?? []
  if (supportedVersions.length === 0) {
    return { unresolved: true, engineLabel }
  }

  const resolution = resolvePromoteVersion({
    localVersion,
    offeredVersions: creatableVersions({ engine, supportedVersions }),
  })
  if (!resolution) return { unresolved: true, engineLabel }

  return {
    version: resolution.version,
    line: promoteVersionLine({ resolution, engineLabel }) ?? undefined,
    unresolved: false,
    engineLabel,
  }
}

// Create the database, and heal the one failure the version can cause.
//
// The sunset list in engine-versions.ts is a mirror of a cloud-side gate that
// /v1/engines does not publish, so it can drift. When it has, the cloud names
// the versions it WILL create in its own rejection: re-resolve against that
// list and retry once. Nothing was created by the rejected call, so the retry
// is a plain create, not a cleanup.
async function createWithVersion(options: {
  name: string
  engine: string
  version?: string
  localVersion?: string
  engineLabel: string
  server?: string
  source: CreateSource
  acknowledgeCapacityRisk: boolean
  say: (message: string) => void
}): Promise<CreateDatabaseResult> {
  const {
    name,
    engine,
    version,
    localVersion,
    engineLabel,
    server,
    source,
    acknowledgeCapacityRisk,
    say,
  } = options
  try {
    return await createDatabase({
      name,
      engine,
      version,
      server,
      source,
      acknowledgeCapacityRisk,
    })
  } catch (error) {
    if (
      !version ||
      !(error instanceof CloudApiError) ||
      !isUnsupportedVersionMessage(error.message)
    ) {
      throw error
    }
    const offeredVersions = parseSupportedVersionsFromError(error.message)
    const retry = offeredVersions
      ? resolvePromoteVersion({ localVersion, offeredVersions })
      : undefined
    say(
      `Cloud does not create ${engineLabel} ${version} any more; creating ` +
        (retry
          ? `${engineLabel} ${retry.version} instead.`
          : `the default ${engineLabel} version instead.`),
    )
    return createDatabase({
      name,
      engine,
      version: retry?.version,
      server,
      source,
      acknowledgeCapacityRisk,
    })
  }
}

async function resolveConnection(
  created: CreateDatabaseResult,
): Promise<{ url?: string; token?: string }> {
  // libSQL needs its token too, which the create response does not promise.
  if (created.connectionString && created.engine !== 'libsql') {
    return { url: created.connectionString }
  }
  try {
    const info = await getConnectionInfo(created.id)
    return { url: info.uri, token: info.password }
  } catch {
    return { url: created.connectionString }
  }
}

function updateFirstMessage(options: {
  dashboard: string
  then: string
}): string {
  return (
    'Your databases need an update before one of them can load a SQLite file ' +
    `into libSQL. Open ${options.dashboard} and update it there: that ` +
    `restarts your databases, for 10 seconds to 2 minutes. ${options.then} ` +
    'Or promote to the Postgres-wire engine instead with ' +
    '--target pgsqlite, which needs no update.'
  )
}

// Says so before the create when the databases already running show it. A
// failed lookup never blocks the promote: assertLoadsSqliteFile checks again.
async function assertNoUpdateNeeded(server: string | undefined): Promise<void> {
  let outdated: string | null = null
  try {
    outdated = await findUpdateBeforeCreate({
      databases: await listDatabases(),
      server: server ?? (await listServerOptions()).defaultServer,
      readVersion: getSpindbVersion,
    })
  } catch {
    return
  }
  if (!outdated) return
  throw new Error(
    updateFirstMessage({
      dashboard: await dashboardUrl(outdated),
      then: 'Then run this command again. Nothing was created.',
    }),
  )
}

// The same check on the new database, for what could not be known before it.
async function assertLoadsSqliteFile(id: string): Promise<void> {
  if (loadsSqliteFile(await getSpindbVersion(id))) return
  throw new Error(
    updateFirstMessage({
      dashboard: await dashboardUrl(id),
      then: 'Then load the data as below.',
    }),
  )
}

type EnvResult = {
  path: string
  keys: string[]
  action?: EnvWriteAction
  error?: string
}

// libSQL takes two values, and they go to .env.production.local so that local
// development stays on the local file.
function writeEnv(options: {
  engine: string
  url?: string
  token?: string
}): EnvResult {
  const { engine, url, token } = options
  const libsql = engine === 'libsql'
  const path = libsql ? LIBSQL_ENV_FILE : '.env'
  const failed = (error: string): EnvResult => {
    process.stderr.write(
      `Skipped --write-env: could not update ./${path}: ${error}\n`,
    )
    return { path, keys: [], error }
  }
  if (!url || (libsql && !token)) {
    return failed('the cloud returned no connection details')
  }
  try {
    if (!libsql) {
      const action = writeEnvAssignment({
        filePath: resolve(process.cwd(), path),
        key: 'DATABASE_URL',
        value: url,
      })
      return { path, keys: ['DATABASE_URL'], action }
    }
    const written = writeLibsqlEnv({
      directory: process.cwd(),
      url,
      token: token ?? '',
    })
    if (isUnignoredByGit(resolve(process.cwd(), path))) {
      process.stderr.write(
        `Warning: git does not ignore ./${path}, and it now holds a live token. Add it to .gitignore.\n`,
      )
    }
    return {
      path,
      keys: [written.urlKey, written.tokenKey],
      action: written.urlAction,
    }
  } catch (error) {
    // The data IS loaded at this point, so an unwritable file is not an import
    // failure and must not be reported as one.
    return failed(error instanceof Error ? error.message : String(error))
  }
}

function libsqlNextSteps(env: EnvResult | null, file: string): string {
  const [urlKey = 'LIBSQL_URL', tokenKey = 'LIBSQL_AUTH_TOKEN'] =
    env?.keys ?? []
  return (
    'Connect with @libsql/client. This uses the local file in development and ' +
    'the cloud when the variables are set:\n' +
    '  createClient({\n' +
    `    url: process.env.${urlKey} ?? ${JSON.stringify(`file:${file}`)},\n` +
    `    authToken: process.env.${tokenKey},\n` +
    '  })\n' +
    'Set both on your host, for example with Vercel:\n' +
    `  vercel env add ${urlKey} production\n` +
    `  vercel env add ${tokenKey} production\n` +
    (env?.action ? '' : 'The token is on the dashboard page above.\n')
  )
}

// `layerbase promote <source> [--from pglite] [--target libsql|pgsqlite] [--name db]
//  [--write-env] [--yes] [--server <s>] [--accept-capacity-risk] [--json]`
export async function runPromote(options: {
  args: string[]
  flags: CommandFlags
}): Promise<number> {
  const { args, flags } = options
  const json = flags.json ?? false
  const interactive = Boolean(process.stdin.isTTY) && !json
  const say = (message: string): void => {
    if (!json) process.stdout.write(`${message}\n`)
  }

  const ref = args[0]
  if (!ref) {
    process.stderr.write(
      'Usage: layerbase promote <file-or-container> [--target libsql|pgsqlite] ' +
        '[--name <db>] [--write-env] [--yes] [--json]\n',
    )
    return 1
  }

  const targetChoice = parseSqliteTarget(flags.target)
  if (!targetChoice.ok) {
    return reportError(new Error(targetChoice.error), json)
  }

  // Create accepts a browser token but import needs a key, so without this a
  // token-only login strands an empty database.
  if (!(await resolveApiKey())) {
    return reportError(
      new Error(
        'Promote needs a Layerbase API key to import your data, and none is ' +
          'saved. Nothing was created. Run `layerbase login` to save one, or ' +
          'create a key at https://layerbase.com/cloud/settings and run ' +
          '`layerbase login --api-key <key>`.',
      ),
      json,
    )
  }

  // 1. Detect the source: filesystem facts + the local spindb container list.
  const classified = classifySource({
    ref,
    from: flags.from,
    probe: probePath(ref),
    instances: await listSpindbInstances(),
  })
  if (!classified.ok) {
    return reportError(new Error(classified.error), json)
  }
  const source = classified.source

  // 2. Map to a cloud engine. Every refusal happens HERE, before anything is
  // created, so an unsupported source never strands an empty database.
  const target = mapTargetEngine({
    source,
    sqliteTarget: targetChoice.target,
  })
  if (!target.ok) {
    return reportError(new Error(target.error), json)
  }

  const toLibsql = target.engine === 'libsql'
  const envRefusal =
    flags.writeEnv && toLibsql ? libsqlEnvRefusal(process.cwd()) : null
  if (envRefusal) {
    return reportError(
      new Error(`--write-env: ${envRefusal}. Nothing was created.`),
      json,
    )
  }

  const name = deriveDatabaseName({ source, explicit: flags.name })

  say(
    `Promote ${describeSource(source)} to a new cloud ${target.engine} ` +
      `database named "${name}".`,
  )
  // Promote CREATES a billable cloud database, so a non-interactive run (no
  // TTY, or --json) must carry --yes rather than proceed unconfirmed. This
  // refusal happens before any network call, so nothing is provisioned.
  const decision = decideConfirmation({
    yes: flags.yes ?? false,
    interactive,
  })
  if (decision === 'refuse') {
    process.stderr.write(
      'Refusing to create a cloud database without confirmation. Pass --yes (-y) to run non-interactively.\n',
    )
    return 1
  }
  if (decision === 'prompt') {
    const ok = await confirm('Continue?')
    if (!ok) {
      process.stdout.write('Aborted.\n')
      return 1
    }
  }

  let tempDir: string | undefined
  let keepDump = false
  try {
    // 3. Produce the artifact to upload. A SQLite or DuckDB file is snapshotted
    // first (its newest rows can live outside the main file), other spindb
    // containers are dumped with spindb's own backup command, and a SQL dump is
    // uploaded as it is.
    let dumpPath: string
    const databaseFile = localDatabaseFile(source)
    if (databaseFile) {
      if (!existsSync(databaseFile.path)) {
        throw new Error(
          `No database file at ${databaseFile.path}. Nothing was created. If ` +
            'this is a local container, start it once and add some data first.',
        )
      }
      tempDir = mkdtempSync(join(tmpdir(), 'layerbase-promote-'))
      dumpPath = await snapshotDatabaseFile({
        ...databaseFile,
        outputDir: tempDir,
      })
    } else if (source.kind === 'spindb') {
      tempDir = mkdtempSync(join(tmpdir(), 'layerbase-promote-'))
      say(`Backing up local container "${source.instance.name}"...`)
      dumpPath = await backupSpindbInstance({
        instance: source.instance,
        outputDir: tempDir,
      })
    } else {
      dumpPath = resolve(source.path)
    }

    const size = statSync(dumpPath).size
    if (size === 0) {
      throw new Error(`Nothing to promote: ${dumpPath} is empty.`)
    }
    const limit = maxImportBytes(target.engine)
    if (size > limit) {
      throw new Error(
        `Too large to promote: ${formatBytes(size)}. The limit is ` +
          `${formatBytes(limit)}. Nothing was created.`,
      )
    }

    if (toLibsql) await assertNoUpdateNeeded(flags.server)

    // 4. Work out which version the cloud will run, then create the database
    // and wait for it to be importable. The version is resolved against the
    // cloud's own offer list rather than sent raw or left blank: a local
    // PostgreSQL 15 container silently landing on 18 is the behavior this
    // replaces.
    const localVersion = sourceEngineVersion(source, target.engine)
    const plan = await planCloudVersion({
      engine: target.engine,
      localVersion,
    })
    if (plan.line) say(plan.line)

    say(`Creating cloud database "${name}" (${target.engine})...`)
    // The source KIND only ('sqlite' | 'duckdb' | 'sql-dump' | 'spindb'), so
    // graduated prototypes are countable. Never the path or the container name:
    // those are the user's filesystem, not our metric. cloud-api sanitizes this
    // again on the way out as a backstop.
    const created = await createWithCapacityConsent({
      create: (acknowledgeCapacityRisk) =>
        createWithVersion({
          name,
          engine: target.engine,
          version: plan.version,
          localVersion,
          engineLabel: plan.engineLabel,
          server: flags.server,
          source: { via: 'promote', kind: source.kind },
          acknowledgeCapacityRisk,
          say,
        }),
      acceptFlag: flags.acceptCapacityRisk ?? false,
      interactive,
      ask: askCapacityRisk,
      warn: (text) => process.stderr.write(`${text}\n`),
    })

    // No offer list was readable, so the cloud picked the version. Say which
    // one it picked when it is not the local major, instead of leaving the user
    // to discover a major upgrade on their own.
    if (
      plan.unresolved &&
      localVersion &&
      created.version &&
      versionMajor(created.version) !== versionMajor(localVersion)
    ) {
      say(
        `Note: local ${plan.engineLabel} ${localVersion} promoted into cloud ` +
          `${plan.engineLabel} ${created.version}.`,
      )
    }

    if (created.status !== 'running') {
      say('Waiting for the database to come up...')
      const status = await waitForRunning(created.id)
      if (status !== 'running') {
        // Keep the dump: the retry command below points at it.
        keepDump = true
        throw new Error(
          `"${created.name}" is still ${status} after ` +
            `${RUNNING_TIMEOUT_MS / 1000}s. It exists but has no data yet. ` +
            `Retry the import with: layerbase import ${dumpPath} --target ${created.name} --yes`,
        )
      }
    }

    // 5. Import through the shipped import path.
    try {
      if (toLibsql) {
        await assertLoadsSqliteFile(created.id)
      }
      const imported = await uploadAndImport({
        filePath: dumpPath,
        size,
        targetId: created.id,
        onProgress: json ? undefined : (message) => say(message),
      })

      const warned = Boolean(imported.fileWarning || imported.writeWarning)

      const connection = await resolveConnection(created)
      const connectionString = connection.url
      const url = await dashboardUrl(created.id)
      const env = flags.writeEnv
        ? writeEnv({ engine: target.engine, ...connection })
        : null

      if (json) {
        writeJson({
          ok: true,
          source: {
            kind: source.kind,
            ...(source.kind === 'spindb'
              ? {
                  container: source.instance.name,
                  engine: source.instance.engine,
                }
              : { path: resolve(source.path) }),
          },
          database: {
            id: created.id,
            name: created.name,
            engine: created.engine,
            version: created.version,
            status: 'running',
          },
          connectionString,
          ...(toLibsql ? { authToken: connection.token } : {}),
          dashboardUrl: url,
          bytesUploaded: imported.bytesUploaded,
          ...(warned ? { warning: imported.message } : {}),
          env,
        })
        return 0
      }

      process.stdout.write(
        `\nPromoted ${describeSource(source)} into "${created.name}" ` +
          `(${formatBytes(imported.bytesUploaded)}).\n\n`,
      )
      if (warned) process.stderr.write(`Warning: ${imported.message}\n\n`)
      if (connectionString)
        process.stdout.write(`${forOutput(connectionString)}\n\n`)
      process.stdout.write(`Dashboard: ${url}\n`)
      process.stdout.write(`${WHAT_HAPPENS_NEXT}\n`)
      if (env?.action) {
        process.stdout.write(
          `Wrote ${env.keys.join(' and ')} to ./${env.path} ` +
            '(no other lines changed).\n',
        )
      }
      if (toLibsql)
        process.stdout.write(
          `\n${libsqlNextSteps(env, localSqlitePath(source) ?? '<path to your SQLite file>')}`,
        )
      return 0
    } catch (error) {
      // The database exists but is empty. Never delete it behind the user's
      // back: say exactly what is there and how to remove it. The dump is kept
      // (see the finally below) so the retry command actually has a file.
      keepDump = true
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(
        `${message}\n\n` +
          `The cloud database "${created.name}" WAS created and is empty. ` +
          'Retry the data load with:\n' +
          `  layerbase import ${dumpPath} --target ${created.name} --yes\n` +
          'or remove it with:\n' +
          `  layerbase cloud delete ${created.name} --yes`,
      )
    }
  } catch (error) {
    return reportError(error, json)
  } finally {
    if (tempDir && !keepDump) rmSync(tempDir, { recursive: true, force: true })
  }
}
