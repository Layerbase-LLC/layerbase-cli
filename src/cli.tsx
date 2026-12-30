import meow from 'meow'
import { render } from 'ink'
import { App } from '@/ui/app'
import { runExec } from '@/commands/connect'
import { runInteractive } from '@/commands/interactive'
import { runTui } from '@/commands/tui'
import { runClone } from '@/commands/clone'
import { runSpindb, SIGINT_EXIT_CODE } from '@/lib/run-spindb'
import { clearTerminal } from '@/lib/terminal'
import { registeredCommandNames } from '@/lib/commands'
import { getVersion } from '@/lib/version'
import { configureCloudAuth } from '@/lib/cloud-api'
import { setRevealSecrets } from '@/lib/cli-output'
import { runWhoami } from '@/commands/whoami-run'
import { runKeyLogin } from '@/commands/key-login'
import {
  runCreate,
  runDestroy,
  runStart,
  runStop,
} from '@/commands/cloud-write'
import { runBranch } from '@/commands/cloud-branch'
import { runPooler } from '@/commands/cloud-pooler'
import { runAgentInit } from '@/commands/agent-init'
import { runMigrate } from '@/commands/migrate'
import { runImport } from '@/commands/import'
import { runPromote } from '@/commands/promote'
import { runRepoInit } from '@/commands/repo-init'
import { REPO_INIT_HELP } from '@/lib/repo-init'
import type { CommandFlags } from '@/ui/app'

const VERSION = getVersion()

const UNIFIED_HELP = `
  Layerbase ${VERSION} - local-first database CLI (also as lbase)

  Local databases (drop-in for spindb - every spindb command works)
    create, ls, start, stop, connect, clone, branch, backup, restore, run,
    query, pull, menu, ...
    Anything not listed under "Cloud account" runs against your local spindb
    install verbatim, flags included. Run "lbase <cmd> --help" for details.
    repo init                     Walkthrough: local databases that follow your
                                  git branches on one stable port

  Cloud account
    login / logout / whoami       Manage your Layerbase session
    cloud ls                      List your cloud databases (--json to script)
    cloud create <name> --engine <e> [--ttl 2h] [--region <r>] [--server <s>]
                                  Provision a database (--server: see Servers)
                                  (--accept-capacity-risk: see Capacity warnings)
    cloud delete <db> --yes       Delete a cloud database
    cloud start / stop <db>       Start or stop a cloud database
    cloud branch <db> <name>      Create/reset/delete/ls database branches
    cloud pooler sync-users <db>  Let SQL-created users use the pooled connection
    cloud connect <db>            Connect with the engine's native client
    cloud clone <db> [name]       Clone a cloud database into local spindb
    cloud connection-string <db>  Print the connection string (reveals password)
    psql / mysql / redis-cli [db] Connect to a cloud database by engine
    promote <file-or-container>   Put a local database in the cloud, data included
    migrate --source <s> --target <db>  Import an external database into a cloud DB
    import <dumpfile> --target <db>      Import a dump file into a cloud database
    agent init [--global]         Install the Layerbase skill for AI agents
    alias                         Set up the short "lb" command
    chat                          Interactive console for your Layerbase account
    tui                           Visual command center for local and cloud databases
                                  (also what a bare "lbase" opens in a terminal)

  Headless auth (CI / agents)
    Set LAYERBASE_API_KEY (or pass --api-key) to run cloud commands with no
    browser: calls go straight to the cloud API. "layerbase login --api-key
    <key>" saves it. Create a key at https://layerbase.com/cloud/settings.

  Capacity warnings
    When your account container or server is under memory or storage
    pressure, "cloud create" and "promote" show a warning with the current
    usage and ask before creating. Without a terminal they exit 7 instead;
    pass --accept-capacity-risk to create anyway. Other capacity 409s exit 5.

  Servers
    "cloud create" and "promote" take --server <value>: shared, or a dedicated
    server id. Without it the team's default server is used (set at
    https://layerbase.com/cloud/team-settings#default-server), then shared on a
    paid shared plan, or the team's only dedicated server. When none applies,
    or the server is not accepting databases, the create is refused with the
    servers you can pass and exits 8.

  Exit codes
    0 success, 1 usage/generic, 3 auth, 4 account paused, 5 capacity (try
    later), 6 quota or rate limit, 7 capacity risk not accepted, 8 server
    choice needed (re-run with --server)

  Secrets
    Connection strings and passwords print redacted (user:****@host). Pass
    --show-secrets (alias --reveal) to print them in full. "cloud
    connection-string" is the deliberate escape hatch and always prints in full.

  Notes
    No arguments opens the database browser when stdin and stdout are terminals.
    Otherwise, it prints this help. "lbase spindb" opens spindb's menu.
    Unregistered commands forward to spindb. Cloud commands are "lbase cloud <verb>".
    "lbase --help" / "--version" show this help / the layerbase version.
    "lbase version" forwards to spindb's version command.

  Examples
    $ lbase                          # the database browser (in a terminal)
    $ lbase create my-db --engine sqlite
    $ lbase login
    $ lbase promote ./app.db --write-env
    $ lbase cloud ls --json
    $ LAYERBASE_API_KEY=sk_... lbase cloud create ci-db --engine postgresql --ttl 2h
    $ lbase psql my-cloud-db
`

const CLOUD_HELP = `
  Cloud account commands

    lbase cloud ls                 List your cloud databases (--json to script)
    lbase cloud create <name> --engine <e> [--ttl 2h] [--region <r>]
                       [--server <s>] [--accept-capacity-risk] [--json]
                                   Provision a database (--ttl makes it transient;
                                   --region picks where it runs, omit for the
                                   default; the server lists valid regions;
                                   --server: shared, or a dedicated server id,
                                   defaults to the team's default server)
    lbase cloud delete <db> --yes  Delete a database (--yes to skip the prompt)
    lbase cloud start <db>         Start a database
    lbase cloud stop <db>          Stop a database
    lbase cloud branch <db> <name>        Create or reuse a branch
    lbase cloud branch reset <db> <name>  Re-fork a branch from its parent
    lbase cloud branch delete <db> <name> Delete a branch
    lbase cloud branch ls <db>            List a database branches
    lbase cloud pooler sync-users <db>    Let users created in SQL connect through
                                          the pooled connection string (run again
                                          after adding users or changing a password)
    lbase cloud connect <db>       Connect with the engine's native client
    lbase cloud clone <db> [name]  Clone a cloud database into local spindb
    lbase cloud connection-string <db> (alias: url)
                                   Print the connection string (reveals password)
    lbase psql / mysql / redis-cli [db]  Connect by engine (no db: pick one)

  "<db>" accepts a cloud database id or its name. Set LAYERBASE_API_KEY (or pass
  --api-key) to run these headlessly with no browser login.

  Connection strings print with the password redacted (user:****@host). Pass
  --show-secrets (alias --reveal) to print them in full. "cloud
  connection-string" is the deliberate escape hatch and always prints in full.

  Capacity warnings: when your account container or server is under memory or
  storage pressure, "cloud create" prints the usage the cloud reports and asks
  before creating. With no terminal (or --json) it exits 7 and creates nothing;
  --accept-capacity-risk creates it anyway. Other capacity refusals exit 5.

  Servers: --server <value> picks the server to create on: shared, or a
  dedicated server id. Without it the team's default server is used (set at
  https://layerbase.com/cloud/team-settings#default-server), then shared on a
  paid shared plan, or the team's only dedicated server. A create that needs a
  choice, or names a server that is not accepting databases, is refused with
  the servers you can pass and exits 8; a server that is briefly unavailable
  exits 5.
`

const MIGRATE_HELP = `
  layerbase migrate - import an external database INTO a cloud database

    layerbase migrate --source <id> --target <db-id-or-name> [creds] [--yes] [--json]
    layerbase migrate --source turso --create <name> [creds] [--write-env] [--yes]

  Create the target in the same command (turso and cloudflare-d1)
    --create <name>  check the source first, then create a cloud libSQL database
                     and import into it. Replaces --target
    --write-env      write the new URL and token to ./.env.production.local when
                     the target is libSQL. Keeps the names your app already uses
                     (TURSO_DATABASE_URL, TURSO_AUTH_TOKEN), else LIBSQL_URL and
                     LIBSQL_AUTH_TOKEN. Your local .env is not changed
    --server <s>, --accept-capacity-risk  as for "layerbase promote"

  Pause writes to the source first: this is a copy, not a sync. If a row count
  changed while it ran, the command says so, exits 1 and does not write the env
  file. It compares row counts only, so it cannot tell when existing rows were
  edited during the copy.

  Sources and their credential flags
    Connection-string sources (paste one URL with --connection-string, alias --url):
      postgres       postgresql://user:password@host:5432/dbname
      mysql          mysql://user:password@host:3306/dbname
      mariadb        mysql://... (a caching_sha2_password MySQL 8 source needs --source mysql)
      redis          redis:// or rediss://
      valkey         redis://, rediss://, valkey:// or valkeys://
      vercel-kv      the store's rediss:// endpoint (Vercel KV now lives on Upstash)
      netlify        netlify database status --show-credentials --branch production
      replit         the production postgresql:// string, or REPLIT_DB_URL for ReplDB
      heroku         heroku config:get DATABASE_URL (or REDIS_URL) -a your-app
      digitalocean   Connection details, Public network, format "Connection string"
      fly            only through your own fly-mpg-proxy app, with ?sslmode=disable
      aiven          the Service URI (postgres://, mysql:// or valkeys://)
      crunchy-bridge the postgres-role URI, or cb uri <cluster>
      mongodb-atlas  mongodb+srv://user:password@cluster.mongodb.net/mydb (to FerretDB)

    API-key sources (we discover the account, then you pick a database):
      neon           --source-key <napi_...>
      supabase       --source-key <sbp_...> --source-secret <db password>
      render         --source-key <rnd_...>
      railway        --source-key <token>
      planetscale    --source-key <service token> --source-id <service token id>
      upstash        --source-key <mgmt api key> --source-id <account email>
      algolia        --source-key <admin api key> --source-id <application id> (--app-id)
      turso          --source-key <auth token> --source-id <libsql:// url> (--url)
      cloudflare-d1  --source-key <api token, D1 Read> --source-id <account id> (--account-id)

    Friendly aliases: --token = --source-key; --app-id / --email / --token-id /
    --account-id / --url fill --source-id; --db-password = --source-secret.

  Picking a source database
    --source-db <label-or-number>  choose among discovered databases in a non-TTY.

  Output
    --json prints ONE final JSON result object (no interim progress lines):
      { ok, runId, status, databaseId, report }  on success
      { ok: false, runId, status, error }         on failure
    Without --json, status + progress lines stream to stdout while the run polls.

  Credentials are never written to stdout, stderr, or --json output. In an
  interactive terminal, missing credentials are prompted for; in CI, a missing
  required flag exits 1 and lists what to pass.
`

const IMPORT_HELP = `
  layerbase import - restore a dump file INTO a cloud database

    layerbase import <dumpfile> --target <db-id-or-name> [--yes] [--json]

  Uploads the dump straight to storage (presigned), then restores it over the
  target database. Validates the file exists and is non-empty first and warns on
  very large files; the server enforces the hard size cap. --json prints a final
  { ok, message, database, engine, bytesUploaded } result.
`

const PROMOTE_HELP = `
  layerbase promote - put a local database in the cloud, data included

    layerbase promote <file-or-container> [--target <t>] [--name <db>]
                      [--from <kind>] [--write-env] [--yes] [--server <s>]
                      [--accept-capacity-risk] [--json]

  It creates a NEW cloud database sized to the source, imports the data, and
  prints the connection string. One command instead of create + dump + import.

  Sources (detected from the argument, never guessed)
    ./app.db, ./app.sqlite, ./app.sqlite3   SQLite file (verified by its header)
    ./analytics.duckdb                      DuckDB file (verified by its header)
    ./dump.sql                              Postgres-dialect SQL dump
    my-local-pg                             a local spindb container, dumped
                                            with spindb's own backup command
    --from pglite ./dump.sql                a PGlite dump (see below)

  Targets
    SQLite sources become a cloud libSQL database, which @libsql/client opens
    with the same SQL as the local file. --target pgsqlite picks SQLite storage
    behind the Postgres wire instead, for psql and Postgres drivers. DuckDB ->
    DuckDB, SQL dumps and PGlite -> PostgreSQL, a spindb container -> the same
    engine in the cloud (SQLite and libSQL follow --target). Desktop-only engines
    (MongoDB, CockroachDB, SurrealDB) are refused with the licensing reason and
    the closest cloud alternative. SQLite and DuckDB
    files can be up to 1 GB, anything else up to 100 MB.

  PGlite data directories
    Not supported directly (that would ship several MB of WASM in every
    install). Dump the directory first with @electric-sql/pglite-tools' pgDump
    and promote the resulting .sql; promote prints the snippet if you point it
    at a directory.

  Flags
    --name <db>    name the cloud database (default: the file or container name)
    --target <t>   libsql (default) or pgsqlite, for SQLite sources
    --from <kind>  force the source kind: pglite, sqlite, duckdb, sql, spindb
    --write-env    libSQL: write the URL and token to ./.env.production.local,
                   under the names your app already uses, else LIBSQL_URL and
                   LIBSQL_AUTH_TOKEN. Other engines: rewrite DATABASE_URL in
                   ./.env. Opt-in, creates the file if missing, never touches
                   other lines
    --yes (-y)     skip the confirmation prompt
    --server <s>   server to create on: shared, or a dedicated server id.
                   Defaults to the team's default server; a refusal lists
                   the servers you can pass and exits 8
    --accept-capacity-risk
                   create the database even when the cloud warns that your
                   account container or server is under memory or storage
                   pressure. Without it, a non-interactive run exits 7 and
                   creates nothing; a terminal run shows the warning and asks
    --json         print one machine-readable result object

  Needs a Layerbase API key (LAYERBASE_API_KEY, --api-key, or a browser login
  that cached one). If the import fails after the database is created, promote
  says so, leaves the empty database in place, and prints the exact retry and
  delete commands rather than deleting anything itself.
`

function printHelp(): void {
  process.stdout.write(`${UNIFIED_HELP}\n`)
}

// Both migrate/import reach meow (registered verbs), which has autoHelp off, so
// a --help/-h/`help` subtoken is handled here explicitly. Reads the raw argv for
// the flag (meow strips it into flags) plus the parsed `help` subtoken.
function wantsHelp(rest: string[]): boolean {
  return (
    process.argv.includes('--help') ||
    process.argv.includes('-h') ||
    rest[0] === 'help'
  )
}

function printCloudHelp(): void {
  process.stdout.write(`${CLOUD_HELP}\n`)
}

// Dispatch a "lbase cloud <verb> ..." invocation to the existing cloud command
// implementations. Flags (e.g. --json on cloud ls) are already parsed by meow.
async function runCloud(rest: string[], flags: CommandFlags): Promise<void> {
  const [sub = '', ...cloudArgs] = rest

  if (!sub) {
    printCloudHelp()
    process.exit(0)
  }

  if (sub === 'ls') {
    render(<App command="ls" args={[]} flags={flags} />)
    return
  }

  if (sub === 'create') {
    process.exit(await runCreate({ args: cloudArgs, flags }))
  }

  if (sub === 'delete' || sub === 'rm' || sub === 'destroy') {
    process.exit(await runDestroy({ args: cloudArgs, flags }))
  }

  if (sub === 'start') {
    process.exit(await runStart({ args: cloudArgs, flags }))
  }

  if (sub === 'stop') {
    process.exit(await runStop({ args: cloudArgs, flags }))
  }

  if (sub === 'branch') {
    process.exit(await runBranch({ args: cloudArgs, flags }))
  }

  if (sub === 'pooler') {
    process.exit(
      await runPooler({ args: cloudArgs, flags, help: wantsHelp(cloudArgs) }),
    )
  }

  if (sub === 'connect') {
    await runExec({ command: 'connect', args: cloudArgs, flags })
    return
  }

  if (sub === 'clone') {
    const dbRef = cloudArgs[0]
    if (!dbRef) {
      process.stderr.write('Usage: layerbase cloud clone <db> [local-name]\n')
      process.exit(1)
    }
    process.exit(await runClone({ dbRef, localName: cloudArgs[1] }))
  }

  // `url` is accepted as a sub-alias for connection-string (matching spindb's
  // own url|connection-string naming).
  if (sub === 'connection-string' || sub === 'url') {
    render(<App command="connection-string" args={cloudArgs} flags={flags} />)
    return
  }

  process.stderr.write(`Unknown cloud command: ${sub}\n`)
  printCloudHelp()
  process.exit(1)
}

// Everything below is a pre-meow raw-argv interception. It is the single
// dispatch point for the whole CLI. We read process.argv verbatim (never
// through meow, which strips/reorders flags and would corrupt forwarded spindb
// commands) and forward everything from the command token onward, flags and
// order preserved. meow is constructed AFTER these interceptions, so it only
// ever parses a genuinely layerbase-owned command.
const rawArgs = process.argv.slice(2)
const firstArgIndex = rawArgs.findIndex((arg) => !arg.startsWith('-'))
const leadingCommand = firstArgIndex >= 0 ? rawArgs[firstArgIndex] : ''

// First-token help/version flags (no command before them) render layerbase's
// own unified help / version. After a spindb-bound token they forward verbatim
// via the fallthrough below (so "lbase create --help" reaches spindb's help).
if (!leadingCommand && rawArgs.length > 0) {
  const flag = rawArgs[0]
  if (flag === '--help' || flag === '-h') {
    printHelp()
    process.exit(0)
  }
  if (flag === '--version' || flag === '-v') {
    process.stdout.write(`${VERSION}\n`)
    process.exit(0)
  }
}

// Bare invocation opens the browser when stdin and stdout are both terminals.
// Otherwise (pipes, redirection, CI), print the unified help and exit 0.
if (rawArgs.length === 0) {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    await runTui()
    process.exit(0)
  }
  printHelp()
  process.exit(0)
}

// Explicit "spindb" prefix: strip the token, forward the rest to spindb. Kept
// as an explicit escape hatch even though bare fallthrough covers most cases.
// A bare "lbase spindb" is spindb's full-screen menu: leaving it (Exit or
// Ctrl+C) clears the screen like quitting any app. Other exit codes keep the
// output so an error stays readable.
if (leadingCommand === 'spindb') {
  const spindbArgs = rawArgs.slice(firstArgIndex + 1)
  const code = await runSpindb(spindbArgs)
  if (spindbArgs.length === 0 && (code === 0 || code === SIGINT_EXIT_CODE)) {
    clearTerminal()
  }
  process.exit(code)
}

// Local-first fallthrough: any first token that is NOT a registered layerbase
// verb forwards verbatim to the local spindb CLI, INCLUDING the token itself,
// flags and order preserved. This is what makes "lbase create / list / backup /
// branch / connect / clone / ls / url ..." behave exactly like the same spindb
// command. The registered verbs are the ONLY bare words layerbase owns; the
// bare namespace otherwise belongs entirely to spindb.
const REGISTERED_COMMANDS = new Set(registeredCommandNames())

if (leadingCommand && !REGISTERED_COMMANDS.has(leadingCommand)) {
  process.exit(await runSpindb(rawArgs.slice(firstArgIndex)))
}

const cli = meow(UNIFIED_HELP, {
  importMeta: import.meta,
  autoHelp: false,
  autoVersion: false,
  version: VERSION,
  flags: {
    print: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    apiUrl: { type: 'string' },
    // Headless auth: an sk_ key overrides the browser JWT and routes cloud
    // calls straight to the cloud /v1 API.
    apiKey: { type: 'string' },
    // Cloud-mutation flags.
    engine: { type: 'string' },
    ttl: { type: 'string' },
    region: { type: 'string' },
    // cloud create / promote: the target server. Resolved by the server only.
    server: { type: 'string' },
    yes: { type: 'boolean', default: false, shortFlag: 'y' },
    // cloud create / promote: proceed when the cloud warns the target is under
    // memory or storage pressure (exit 7 without it in a non-interactive run).
    acceptCapacityRisk: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    global: { type: 'boolean', default: false },
    // migrate / import / promote flags.
    source: { type: 'string' },
    target: { type: 'string' },
    // promote-only flags.
    from: { type: 'string' },
    name: { type: 'string' },
    writeEnv: { type: 'boolean', default: false },
    sourceDb: { type: 'string' },
    // migrate-only: create the target under this name.
    create: { type: 'string' },
    connectionString: { type: 'string' },
    sourceKey: { type: 'string' },
    sourceId: { type: 'string' },
    sourceSecret: { type: 'string' },
    // Friendly per-source credential aliases (resolved in migrate.ts).
    appId: { type: 'string' },
    email: { type: 'string' },
    tokenId: { type: 'string' },
    accountId: { type: 'string' },
    token: { type: 'string' },
    url: { type: 'string' },
    dbPassword: { type: 'string' },
    // Print connection strings with their password instead of the default
    // `****` (issue #53). `--reveal` is the short alias.
    showSecrets: { type: 'boolean', default: false },
    reveal: { type: 'boolean', default: false },
  },
})

// The --api-key flag wins over LAYERBASE_API_KEY and the stored key, and
// --api-url over the stored host. Set once before any cloud command runs.
configureCloudAuth({ apiKey: cli.flags.apiKey, apiUrl: cli.flags.apiUrl })

// Redaction is the default for everything printed from here on; this is the
// single opt-out, set before any command runs (see lib/cli-output).
setRevealSecrets(Boolean(cli.flags.showSecrets || cli.flags.reveal))

const EXEC_COMMANDS = new Set(['psql', 'redis-cli', 'mysql'])

const [command = '', ...rest] = cli.input

if (command === 'help') {
  printHelp()
  process.exit(0)
} else if (command === 'whoami') {
  process.exit(await runWhoami({ json: cli.flags.json ?? false }))
} else if (command === 'login' && cli.flags.apiKey) {
  // Headless key login (no browser). Interactive browser login still runs via
  // the Ink <Login> below when no --api-key is passed.
  process.exit(
    await runKeyLogin({
      apiKey: cli.flags.apiKey,
      json: cli.flags.json ?? false,
    }),
  )
} else if (command === 'agent') {
  const [sub] = rest
  if (sub === 'init') {
    process.exit(await runAgentInit({ flags: cli.flags }))
  }
  process.stderr.write('Usage: layerbase agent init [--global] [--force]\n')
  process.exit(1)
} else if (command === 'chat') {
  // chat is the account console. A bare launch opens the database browser.
  // It needs a real terminal for the prompt.
  if (!process.stdin.isTTY) {
    process.stderr.write('layerbase chat needs an interactive terminal.\n')
    process.exit(1)
  }
  await runInteractive(cli.flags)
} else if (command === 'tui') {
  if (!process.stdin.isTTY) {
    process.stderr.write('layerbase tui needs an interactive terminal.\n')
    process.exit(1)
  }
  await runTui()
  process.exit(0)
} else if (command === 'migrate') {
  if (wantsHelp(rest)) {
    process.stdout.write(`${MIGRATE_HELP}\n`)
    process.exit(0)
  }
  process.exit(await runMigrate({ flags: cli.flags }))
} else if (command === 'import') {
  if (wantsHelp(rest)) {
    process.stdout.write(`${IMPORT_HELP}\n`)
    process.exit(0)
  }
  process.exit(await runImport({ args: rest, flags: cli.flags }))
} else if (command === 'promote') {
  if (wantsHelp(rest)) {
    process.stdout.write(`${PROMOTE_HELP}\n`)
    process.exit(0)
  }
  process.exit(await runPromote({ args: rest, flags: cli.flags }))
} else if (command === 'repo') {
  if (wantsHelp(rest)) {
    process.stdout.write(`${REPO_INIT_HELP}\n`)
    process.exit(0)
  }
  process.exit(await runRepoInit({ args: rest }))
} else if (command === 'cloud') {
  await runCloud(rest, cli.flags)
} else if (EXEC_COMMANDS.has(command)) {
  await runExec({ command, args: rest, flags: cli.flags })
} else {
  // login, logout, whoami, alias.
  render(<App command={command} args={rest} flags={cli.flags} />)
}
