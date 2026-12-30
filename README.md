# Layerbase CLI

<p align="center">
  <a href="https://layerbase.com/docs/cli">
    <img src="https://raw.githubusercontent.com/Layerbase-LLC/layerbase-cli/main/assets/social-preview.png" alt="Layerbase CLI: build locally, promote to the cloud" width="100%" />
  </a>
</p>

[![npm version](https://img.shields.io/npm/v/layerbase.svg)](https://www.npmjs.com/package/layerbase)
[![npm downloads](https://img.shields.io/npm/dm/layerbase.svg)](https://www.npmjs.com/package/layerbase)
[![license](https://img.shields.io/npm/l/layerbase.svg)](#license)

**One CLI for local and cloud databases.**

Moving a database from your laptop to the cloud usually means new tools, a dump and restore, and passwords in your shell history. The Layerbase CLI handles both sides: build locally, then promote to [Layerbase Cloud](https://layerbase.com) with your data.

- **Run databases locally:** every [spindb](https://github.com/robertjbass/spindb) command works, with no account
- **Promote in one command:** SQLite, DuckDB, SQL dumps and supported local databases, data included
- **Connect safely:** open `psql`, `mysql` or `redis-cli` without typing a password or pasting a connection string
- **Databases that follow git** - `lbase repo init` ties a local database to your git branches on one stable port
- **Branch cloud databases:** create, reset and delete a copy per feature or pull request
- **Migrate from elsewhere:** Neon, Supabase, PlanetScale, Railway, Upstash and more
- **Built for CI and agents:** API keys, JSON output, meaningful exit codes and an installable agent skill

[Install](#install) | [Quick start](#quick-start) | [Commands](#cloud-account) | [Promote](#promote-a-local-database-to-the-cloud) | [Migrate](#migrations-and-imports) | [CI and agents](#headless-auth-ci-and-agents) | [License](#license)

## Install

```bash
npm i -g layerbase
# or
pnpm add -g layerbase
# or
bun add -g layerbase
```

This installs two commands, `layerbase` and a shorter `lbase`. For a two-letter
`lb`, run `layerbase alias` (it only claims `lb` if nothing else owns it).

## Quick start

```bash
# Local: no account needed
lbase create my-db --engine postgresql --start

# Cloud
lbase login                  # sign in through your browser
lbase promote my-db          # create it in the cloud, data included
lbase cloud ls               # list your cloud databases
lbase psql <cloud-db>        # connect, no password typed
```

Run `lbase` by itself to browse local and cloud databases in your terminal.
`lbase login` also saves your account's API key, which promote uses to import
your data. With no browser, use `lbase login --api-key <key>` instead.

**The rule: bare commands are local, `lbase cloud <verb>` is cloud.** So
`lbase ls` lists local databases and `lbase cloud ls` lists cloud ones.

## Local databases (drop-in for spindb)

Every spindb command works. Anything that is not a layerbase verb (see the
[cloud commands](#cloud-account) below) forwards straight to your local
[spindb](https://github.com/robertjbass/spindb) install, with every flag and the
exit code preserved:

```bash
lbase create my-db --engine postgresql    # == spindb create my-db --engine postgresql
lbase ls                                 # == spindb list
lbase start my-db                        # == spindb start my-db
lbase backup my-db                       # == spindb backup my-db
lbase branch my-db feature-x             # == spindb branch my-db feature-x
lbase <cmd> --help                       # == spindb <cmd> --help
```

Bare `lbase` with no arguments opens the database browser (`lbase tui`) only
when both stdin and stdout are terminals (TTYs). Otherwise, it prints the
unified help and exits 0. `lbase spindb` opens spindb's own interactive menu.
Unregistered commands, such as `create` and `list`, still forward to spindb.
If spindb does not recognize a command either, spindb's own error is shown and
the exit code is nonzero.

### Databases that follow your git branches

`lbase repo init` walks you through tying local databases to a git repo. After setup, switching branches puts the matching database on one stable port, so your `DATABASE_URL` stays the same.

```bash
cd my-app
lbase repo init
```

A live diagram shows how your choices affect the branch flow.

- **Mode.** In Local Mode (default), feature branches fork from your local staging database. An optional production branch shares that database. In Mirror Mode, production and staging each get their own local database, and feature branches fork from staging or a branch you pick.
- **Base database.** Use an existing local database, create one, or clone one of your Layerbase databases.
- **Branch roles and policies.** Pick your staging and production branches. By default, switching branches stops the database you leave. You can choose to delete feature databases without child branches instead. In Mirror Mode, you can also reset staging when you start a new feature branch.

The confirmation screen shows the equivalent `spindb branch init` command for scripts or CI. To create a PostgreSQL database, choose one of these setups.

```bash
# Local Mode
lbase branch init myapp --engine postgresql --staging-branch main
```

```bash
# Or Mirror Mode
lbase branch init myapp --engine postgresql --mode mirror \
  --production-branch main --staging-branch dev
```

After either command, sync once for the current branch. The git hook handles later branch switches.

```bash
lbase branch sync
lbase branch status    # mode, branch roles and the database for this branch
```

The walkthrough requires spindb 0.79.0 or newer. Keep `spindb` on your `PATH` for the git hook. Starting in 0.80.0, deleting on switch and resetting staging each require a local opt-in. `branch init` sets it for the clone where you choose the policy. Other clones opt in separately with `git config spindb.onSwitch delete` or `git config spindb.resetStagingOnNewFeature true`.

### Bring databases back after a restart

With spindb 0.81.0 or newer, you can restart local databases that were running before a reboot.

```bash
lbase list --running       # only what is running now
lbase list --was-running   # previously running servers that are now down
lbase start --was-running  # start those again, each on its own port
```

Nothing is installed to run at login. Add `lbase start --was-running` to your own login setup if you want it automatic.

## Cloud account

Along with `lbase repo init`, layerbase handles the following commands directly.

| Command | Description |
| --- | --- |
| `lbase login` | Sign in via the browser; stores a token in `~/.layerbase-cli`. |
| `lbase login --api-key <key>` | Save a personal `sk_` API key for headless use (no browser). |
| `lbase logout` | Remove the stored credentials. |
| `lbase whoami` | Show the signed-in account (and API-key usage in key mode) (`--json`). |
| `lbase cloud ls` | List your cloud databases and branches (`--json` for scripting). |
| `lbase cloud create <name> --engine <e> [--ttl 2h] [--region <r>] [--server <s>]` | Provision a database (`--ttl` makes it transient; `--region` picks where it runs, omit it for the default, and the server refuses an unknown or plan-restricted region with what to do; `--server` picks the server, see [Choosing a server](#choosing-a-server); `--accept-capacity-risk`, see [Capacity warnings](#capacity-warnings)). |
| `lbase cloud delete <db> --yes` | Delete a database (`--yes`/`-y` to skip the prompt). |
| `lbase cloud start <db>` / `stop <db>` | Start or stop a database. |
| `lbase cloud branch <db> <name>` | Create or reuse a branch (idempotent). |
| `lbase cloud branch reset <db> <name>` | Re-fork a branch from its parent. |
| `lbase cloud branch delete <db> <name>` | Delete a branch. |
| `lbase cloud branch ls <db>` | List a database's branches (`--json`). |
| `lbase cloud pooler sync-users <db>` | Let users created in SQL connect through the pooled connection string (`--json`; see [SQL-created users and the pooler](#sql-created-users-and-the-pooler)). |
| `lbase cloud connect <db>` | Connect with the engine's native client. |
| `lbase cloud clone <db> [name]` | Clone a cloud database into a local spindb container. |
| `lbase cloud connection-string <db>` | Print the connection string (reveals the password; alias: `url`; `--json`). |
| `lbase psql [db]` | Connect to a cloud Postgres-family database. With no `db`, pick one from a list. |
| `lbase redis-cli <db>` | Connect to a cloud Redis / Valkey database. |
| `lbase mysql <db>` | Connect to a cloud MySQL / MariaDB database. |
| `lbase promote <file-or-container>` | Create a cloud database from a local file or spindb container, data included (`--server <s>`, see [Choosing a server](#choosing-a-server)). |
| `lbase migrate --source <id> --target <db>` | Migrate an external database into a cloud database. |
| `lbase migrate --source turso --create <name>` | Create a cloud libSQL database and move a Turso database into it. |
| `lbase import <dumpfile> --target <db>` | Import a dump file into a cloud database. |
| `lbase agent init [--global]` | Install the Layerbase skill for AI coding agents. |
| `lbase alias` | Set up the short `lb` command (only if it is free). |
| `lbase chat` | Interactive console for your Layerbase account. |

`<db>` accepts a cloud database id or its name. Add `--print` to
`cloud connect` to show the connection details instead of launching a client.

**Connection strings print redacted.** Anywhere the CLI prints one - `cloud ls
--json`, `cloud create`, `cloud branch`, `promote`, error messages - the
password is replaced with `****` (`postgresql://shop:****@host:5432/shop`), so a
transcript, a CI log or a support paste carries no working credential. Pass
`--show-secrets` (alias `--reveal`) to print them in full. The same masking
covers the discrete credential fields the API returns beside a connection
string (`password`, `restToken`, `psPassword`). The one exception is
`cloud connection-string` (alias `url`), the deliberate escape hatch for piping
a credential into an app: it always prints in full.

`cloud ls` lists databases **and their branches** in one table. When the account
has branches, a `PARENT` column names each branch's parent database (`-` on a
primary) and a footer splits the rows, because branches do not count toward your
plan's database limit: never read the row count as your database count. In
`--json`, a branch is any row with `parentId` set (`parentName` names its
parent); rows are passed through from the API with the connection-string
password and the discrete credential fields (`password`, `restToken`,
`psPassword`) masked as `****` (`--show-secrets` keeps the real values).
`lbase cloud` with no subcommand prints the cloud help. Cloud mutation commands
(`create`, `delete`, `start`, `stop`, `branch`, `pooler`) run against the cloud API and
need an API key (see [Headless auth](#headless-auth-ci-and-agents)); every one
supports `--json` and returns a meaningful exit code.

### Choosing a server

`cloud create` and `promote` take `--server <value>`: the server to create on,
either `shared` or a dedicated server id (as listed in team settings and in the
refusal below). `dedicated` also works when the team has exactly one dedicated
server, and so does a dedicated server's name.

Without `--server`, the target is chosen in this order:

1. The team's default server, set at
   https://layerbase.com/cloud/team-settings#default-server.
2. Shared, when the team owner has a paid shared plan.
3. The team's dedicated server, for a team with only one dedicated server.

When none of these applies, the create is refused and nothing is created. The
same happens when the chosen server is not accepting new databases or matches
no server. The CLI prints the server's message, then the servers you can pass:

```
Servers:
  shared  Shared
  <server-id>  <server name> (not accepting: <reason>)
Pass --server <value> to choose one.
Set the team default server at https://layerbase.com/cloud/team-settings#default-server
```

These refusals exit `8`. With `--json` the error object also carries
`serverOptions` (each with `server`, `name`, `kind`, `accepting` and, when not
accepting, `reason`) and `settingsUrl`. A server that is briefly unavailable
(`server_unavailable`) exits `5`: try again shortly.

In `lbase tui`, `n` on the Cloud tab opens a create form with the same choice
as a server step (tab to it, left and right to choose), starting on the team's
default server. Servers that are not accepting new databases are shown with the
reason and cannot be picked; with a single option the step is skipped.

### Capacity warnings

Layerbase places your databases inside shared VMs and containers. When your
account container or its server is already under memory or storage pressure,
`cloud create` and `promote` do not create the database straight away. They
print the usage the cloud reports, for example:

```
Capacity warning:
  Memory at 84% used (warning threshold 75%) on your account container
```

followed by this notice:

> Layerbase stays affordable by provisioning databases for you inside shared
> VMs and containers. Your plan allows several databases in one container. That
> does not make it the right architecture for every workload. Based on your
> current usage, adding another database here is likely to cause slowdowns or a
> crash, which can result in data loss. If you proceed, you accept that risk,
> and Layerbase may not be able to recover lost data. We recommend upgrading
> your plan or adding a dedicated server.

- **In a terminal**, an arrow-key prompt asks whether to proceed. Cancel is
  selected by default.
- **With `--accept-capacity-risk`**, the warning still prints and the create
  goes ahead.
- **Without a terminal (CI, pipes) or with `--json`**, and without the flag,
  nothing is created and the command exits `7` with a hint to re-run with
  `--accept-capacity-risk`.

The CLI never retries on its own: a refused create is sent again at most once,
and only after you accept the risk.

### SQL-created users and the pooler

Users you create in SQL (`CREATE USER`, or `CREATE ROLE ... LOGIN`) work on the
direct connection string immediately. The pooled connection string only accepts
them after a sync:

```sh
lbase cloud pooler sync-users my-db
```

Run it after creating or changing users, and again after adding users or
changing a password. No password is sent: the cloud reads the users from your
database. Synced users survive restarts and wakes. PostgreSQL, MySQL and
MariaDB only.

The output lists the users synced, the users skipped (for example a user with
no password) and any warnings, each with a detail line that carries the exact
fix, such as the `DROP USER` statement that removes an anonymous account
shadowing your user. `--json` prints the cloud's response with `ok: true`
added.

If a pooler did not take the users yet, the command prints a warning on stderr
and the users apply when that pooler next starts, or when you run the command
again. That case still exits `0`, because the users are saved; a script that
needs the pooled string to work right away checks `"applied"` in the `--json`
output. A failed call exits non-zero by the usual exit codes: a sync already
running or one that ran in the last few seconds exits `6` and says how long to
wait (`retryAfterSeconds` in `--json`), and a database with no pooled endpoint,
or one that is not in a state to sync, exits `5`.

## Promote a local database to the cloud

`lbase promote` is the graduation path for a prototype: it creates a **new**
cloud database sized to the source, imports the data, and prints the connection
string. One command instead of create, dump, and import.

```bash
lbase promote ./app.db                    # SQLite file
lbase promote ./analytics.duckdb          # DuckDB file
lbase promote ./dump.sql                  # Postgres-dialect SQL dump
lbase promote my-local-pg                 # a local spindb container
lbase promote ./app.db --write-env --yes  # and save the URL and token for production
```

Promote creates a new cloud database, so it shows the same
[capacity warning](#capacity-warnings) as `cloud create` when your account
container or server is under pressure; `--accept-capacity-risk` proceeds without
the prompt.

The source is **detected, never guessed**: binary files are identified by their
header (a `.db` that is really a DuckDB file is treated as DuckDB), `.sql` is a
Postgres-dialect dump, and a bare name is looked up against your local spindb
containers. Anything ambiguous fails with an actionable message; `--from
pglite|sqlite|duckdb|sql|spindb` forces the kind.

| Source | Cloud target |
| --- | --- |
| SQLite file (`.db`, `.sqlite`, `.sqlite3`) | `libsql`, or `sqlite` (SQLite storage behind the Postgres wire) with `--target pgsqlite` |
| DuckDB file (`.duckdb`) | `duckdb` |
| SQL dump (`.sql`), PGlite dump | `postgresql` |
| spindb container | the same engine in the cloud (SQLite and libSQL containers follow `--target`) |

A SQLite file becomes a libSQL database, which speaks the same SQL. The same
code can then use the local file in development and the cloud in production:

```ts
import { createClient } from '@libsql/client'

const db = createClient({
  url: process.env.LIBSQL_URL ?? 'file:./app.db',
  authToken: process.env.LIBSQL_AUTH_TOKEN,
})
```

Use `--target pgsqlite` when your app connects with a Postgres driver. For a
database that is already hosted on Turso, use `lbase migrate --source turso`.

If your other cloud databases have not been updated recently, promote asks you to
update them in the dashboard first. It usually says so before it creates
anything. When it can only tell afterwards, it keeps the snapshot and prints the
command that loads it.

SQLite and DuckDB files can be up to 1 GB, anything else up to 100 MB. The size
is checked before anything is created. If the file depends on SQL functions the
server does not have (a leftover SQLite Sync trigger, for example), promote loads
it and warns which tables cannot be written to. Desktop-only engines (MongoDB, CockroachDB, SurrealDB) are refused with the
licensing reason and the closest cloud alternative, and a spindb engine whose
local backup format the cloud import endpoint cannot restore is refused with a
pointer at `lbase migrate`. An unsupported source is refused **before** anything
is created, so it never leaves an empty database behind.

**PGlite data directories** are not supported directly (that would put several MB
of WASM in every install). Dump the directory first and promote the `.sql`:

```js
const db = await PGlite.create('./pgdata') // @electric-sql/pglite
const dump = await pgDump({ pg: db }) // @electric-sql/pglite-tools/pg_dump
await writeFile('./dump.sql', await dump.text()) // node:fs/promises
```

```bash
lbase promote ./dump.sql
```

A SQLite file is uploaded as a consistent snapshot, so rows still in its `-wal`
file are included and your app can keep running. This uses Node 22.16 or newer, or
the `sqlite3` command-line tool. A DuckDB file with a `.wal` beside it is refused
until you close the app that has it open.

`--write-env` is opt-in. For libSQL it writes the URL and token to
`./.env.production.local`, under the names your app already uses or as
`LIBSQL_URL` and `LIBSQL_AUTH_TOKEN`, so local development stays on the local
file. For every other engine it rewrites `DATABASE_URL` in `./.env`. It creates
the file when missing, leaves every other line untouched, ignores commented-out
assignments, and prints what it did. `--json` prints one result object with the
database, the connection string (plus `authToken` for libSQL), the dashboard URL,
and the bytes uploaded.
`--name` overrides the derived database name. If the import fails after the
database is created, promote says the database exists and is empty and prints the
exact retry and delete commands; it never deletes anything on your behalf.

**The cloud database runs your local version**, not whatever the cloud happens to
default to. A spindb container reports the exact binary it installed (`18.6.0`),
and the cloud offers the identifiers it will create (`18`, `11.4`, `3`,
`19.0.0-beta.3`), so promote matches the local version against the engine's real
offer list and names the result before it creates anything:

```
Local PostgreSQL 18.6.0 maps to cloud PostgreSQL 18: Layerbase Cloud names its
versions by release line, so this is the same line at its current release.
```

When your version is no longer offered, promote says so and uses the newest
stable version on offer (never a prerelease, unless you are running one
yourself):

```
Local PostgreSQL 15.4 is no longer offered in cloud; creating PostgreSQL 18.
Check your app against it before you switch over.
```

A source with no version of its own (a bare `.sqlite`/`.duckdb` file, a `.sql`
dump) is left to the cloud default, silently, as before.

The create request records how the database was made: `promote` (with the kind
of source it came from, one of `sqlite`, `duckdb`, `sql-dump`, `spindb`) or a
plain `cli` create. That is the whole payload - your file paths, filenames, and
local container names never leave your machine.

## Migrations and imports

`lbase migrate` imports an external database **into a cloud database**, and `lbase import` restores a whole-database dump file. Both are headless (need
an API key), support `--json`, and never write credentials to stdout, stderr, or
JSON output. Run `lbase migrate --help` for the full per-source flag list.

```bash
# Connection-string sources (paste one URL):
lbase migrate --source postgres --target my-db \
  --connection-string "postgresql://user:pass@host:5432/db" --yes

lbase migrate --source heroku   --target my-db \
  --connection-string "$(heroku config:get DATABASE_URL -a your-app)" --yes

# API-key sources (we discover the account, then you pick a database):
lbase migrate --source neon    --target my-db --source-key napi_... --yes
lbase migrate --source algolia --target my-search --source-key <admin-key> --app-id <app-id> --yes
lbase migrate --source turso   --target my-libsql --source-key <token> --url libsql://... --yes
lbase migrate --source cloudflare-d1 --target my-libsql \
  --source-key <api-token> --account-id <account-id> --yes

# Whole-database dump import:
lbase import ./backup.dump --target my-db --yes
```

### Leave Turso in one command

```bash
lbase migrate --source turso --create my-app --write-env
```

It asks for your Turso database URL and token and checks them, creates a cloud
libSQL database, copies your schema and data, compares row counts, and writes
the new URL and token to `.env.production.local`. The names your app already
uses (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`) are kept, so an app on
`@libsql/client` needs no code change; without them it writes `LIBSQL_URL` and
`LIBSQL_AUTH_TOKEN`. Your local `.env` is not changed.

Pause writes to Turso first: this is a copy, not a sync. If a row count changed
during the copy, the command says so, exits `1` and writes no env file. It
compares row counts only, so it cannot tell when existing rows were edited
during the copy.

Then set the same two values on your host and redeploy. `--create` and
`--write-env` also work with `--source cloudflare-d1`. `--write-env` refuses
before it creates anything when git tracks `.env.production.local`.

Connection-string sources (paste one URL with `--connection-string`, alias
`--url`): `postgres`, `mysql`, `mariadb`, `redis`, `valkey`, `vercel-kv`,
`netlify`, `replit`, `heroku`, `digitalocean`, `fly`, `aiven`,
`crunchy-bridge`, `mongodb-atlas` (to FerretDB).

API-key sources (we list the account's databases, then you pick one): `neon`,
`supabase`, `render`, `railway`, `planetscale`, `upstash`, `algolia` (to
Meilisearch), `turso` and `cloudflare-d1` (to libSQL). They take `--source-key`
(alias `--token`) plus, where needed, `--source-id` (aliases `--app-id`,
`--email`, `--token-id`, `--account-id`, and `--url` for a Turso database URL)
and `--source-secret` (alias `--db-password`, Supabase only). When multiple
source databases are discovered, pick one with `--source-db <label-or-number>`
(or interactively on a TTY).

A few sources have a trap worth knowing before you start. `replit` and `heroku`
each cover two products: paste the Postgres string for a Postgres target, or
`REPLIT_DB_URL` / `REDIS_URL` for a key-value target (land a Heroku Key-Value
Store on Valkey, not Redis). A `fly` Managed Postgres cluster is only reachable
through your own MPG proxy app with `?sslmode=disable`, or by pushing with
`pg_dump` from inside Fly; see
[layerbase.com/migrate/fly](https://layerbase.com/migrate/fly). And a MySQL 8
source on the default `caching_sha2_password` auth cannot be read by the MariaDB
dump tools, so use `--source mysql` for those rather than `--source mariadb`.

`--json` on `migrate` prints **one** final result object (no interim progress
lines): `{ ok, runId, status, databaseId, report, needsReview }` on success or
`{ ok: false, runId, status, error }` on failure; without `--json`, status and
progress stream while the migration run polls. `--yes` (`-y`) confirms
non-interactively; a migration or import may overwrite the target's data, so a
non-TTY run without `--yes` refuses and exits `1`.

## Headless auth (CI and agents)

For CI pipelines and coding agents, authenticate with a personal API key instead
of the browser flow. Create one in the dashboard at
[layerbase.com/cloud/settings](https://layerbase.com/cloud/settings), then
either export it or save it:

```bash
export LAYERBASE_API_KEY=sk_...        # env var: no login step needed at all
# or
lbase login --api-key sk_...           # persists it to ~/.layerbase-cli (0600)
# or, per-invocation
lbase cloud ls --api-key sk_... --json
```

Precedence is `--api-key` flag > `LAYERBASE_API_KEY` env > stored key. When a key
is in play, cloud calls go **directly** to the cloud API (the browser-JWT proxy
is skipped). Note: a key is tied to one account and works against your primary
control plane.

A transient database auto-deletes at its TTL, so a crashed CI run cannot strand
a database against your quota. Where the engine supports branching, a
branch-per-run (branch from a seeded parent, `reset` between runs, `delete` on
teardown) is the cheaper CI primitive.

```yaml
# .github/workflows/test.yml (excerpt)
env:
  LAYERBASE_API_KEY: ${{ secrets.LAYERBASE_API_KEY }}
steps:
  - run: npm i -g layerbase
  - run: |
      # --show-secrets: without it connectionString comes back with the
      # password masked (****) and is not connectable.
      DB=$(lbase cloud create "ci-$GITHUB_RUN_ID" --engine postgresql --ttl 2h --json --show-secrets)
      echo "DATABASE_URL=$(echo "$DB" | jq -r .connectionString)" >> "$GITHUB_ENV"
  - run: npm test
  - if: always()
    run: lbase cloud delete "ci-$GITHUB_RUN_ID" --yes || true
```

Exit codes for scripting: `0` success, `1` usage/generic, `3` auth (invalid or
revoked key), `4` account paused, `5` capacity (try again later), `6` quota or
rate limit, `7` capacity risk not accepted (the target is under memory or
storage pressure; re-run with `--accept-capacity-risk` to create anyway, see
[Capacity warnings](#capacity-warnings)), `8` server choice needed (re-run with
`--server`, see [Choosing a server](#choosing-a-server)).

## Agents

`lbase agent init` installs the Layerbase skill so a coding agent (Claude Code,
etc.) knows how to use Layerbase. It writes `./.claude/skills/layerbase/SKILL.md`
(or `~/.claude/skills/layerbase/SKILL.md` with `--global`), fetching the latest
skill from `https://layerbase.com/skill.md` and falling back to the bundled copy
offline. It then prints an `AGENTS.md` snippet for Codex and other agents.

**Rule of thumb: bare = spindb, cloud = `lbase cloud <verb>`.** So `lbase ls`
lists your **local** containers (spindb) and `lbase cloud ls` lists your
**cloud** databases; likewise `lbase url` / `lbase connect` are local while
`lbase cloud connection-string` / `lbase cloud connect` are cloud.

### Help and version

`lbase --help` / `-h` and `lbase help` render this unified help. `lbase --version`
/ `-v` print the layerbase version. Because everything else forwards to spindb,
`lbase version` (no dashes) forwards to **spindb's** `version` command, and
`lbase <cmd> --help` reaches spindb's help for that command.

## The chat console

`lbase chat` opens an interactive console for your Layerbase account (a
Claude-Code-style prompt). Type `/help` to see commands, `/spindb` (or `/menu`)
to hand off to local spindb, `/quit` to exit. Inside the console, `/ls`,
`/connect`, and `/clone` mean the **cloud** commands (it is the cloud console).

## The spindb bridge

[spindb](https://github.com/robertjbass/spindb) manages local database
containers; `layerbase` adds the cloud account layer around it.

```bash
layerbase spindb                  # open spindb's own menu
layerbase spindb create my-db     # run any spindb command locally
```

spindb is found on your `PATH`, or run through `npx` / `pnpx` / `bunx` if it is
not installed. Local spindb commands need no login.

## Connecting without a connection string

Passing `psql "postgresql://user:SECRET@host/db"` leaks the password into your
shell history, into `ps` while the client runs, and into terminal scrollback.
`layerbase` resolves the database over TLS and hands the credential to the
client through an environment variable or a transient `0600` file that is
deleted on exit. The password is never an argv value.

| Engine | How the password is passed |
| --- | --- |
| Postgres family | `PGPASSFILE` (temp `0600` file), deleted on exit |
| MySQL / MariaDB | `--defaults-extra-file` (temp `0600` file), deleted on exit |
| Redis / Valkey | `REDISCLI_AUTH` environment variable |
| Other engines | `layerbase cloud connection-string` / `--print` |

Everything the CLI PRINTS is redacted by default for the same reason: see
[Connection strings print redacted](#cloud-account) above.

Connecting requires the engine's native client (`psql`, `mysql`, `redis-cli`)
on your `PATH`.

## Authentication

`layerbase login` opens your browser, you sign in with GitHub or Google, and a
30-day token is returned to a loopback server the CLI runs on `127.0.0.1`. A
state nonce ties the response to your login, and the token is only ever
delivered to a loopback address. It is stored at
`~/.layerbase-cli/credentials.json` (mode `0600`). This mirrors how the
Layerbase desktop app signs in. Run `layerbase logout` to remove it.

For non-interactive use (CI, agents), skip the browser entirely with an API key:
see [Headless auth](#headless-auth-ci-and-agents).

## The `lb` shortcut

The CLI installs as `layerbase` and `lbase`. For a two-letter `lb`, run
`layerbase alias` (or pick it from the menu). It creates `lb` next to the
`layerbase` binary, but only when `lb` is not already taken on your system (for
example, Debian's `live-build` ships an `lb`). If it is taken, the CLI leaves it
alone and suggests a shell alias instead.

## Configuration

| Variable | Purpose |
| --- | --- |
| `LAYERBASE_API_KEY` | Personal `sk_` API key for headless cloud access (see [Headless auth](#headless-auth-ci-and-agents)). |
| `LAYERBASE_API_URL` | Override the web API base used by the browser-login flow (default `https://layerbase.com`). |
| `LAYERBASE_CLOUD_API_URL` | Override the cloud API base used in key mode (default `https://cloud.layerbase.dev`). |

## Requirements

- Node.js 20 or newer (22 or newer for local commands, which run spindb).
- For `cloud connect` / `psql` / `redis-cli` / `mysql`: the matching native
  client on your `PATH`.

## For maintainers

The bare command namespace belongs to spindb. **New cloud functionality goes
under the `cloud` namespace (`lbase cloud <verb>`), or must be proven
collision-free against `spindb --help` INCLUDING aliases before it can claim a
bare verb.** The registered layerbase verbs are the single source of truth in
`src/lib/commands.ts`, and `scripts/check-spindb-collisions.ts` (part of
`pnpm check`) fails the build if any registered bare verb collides with a spindb
command. See `CLAUDE.md` for the full contract.

## License

This CLI is ISC licensed, [Layerbase, LLC](https://layerbase.com).

Local commands run [spindb](https://github.com/robertjbass/spindb), a separate
program under [PolyForm Noncommercial 1.0.0](https://github.com/robertjbass/spindb/blob/main/LICENSE).
Commercial use of spindb requires a separate license.
