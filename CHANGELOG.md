# Changelog

Notable changes to the `layerbase` CLI. Newest first.

## Unreleased

### Added

- `lbase promote` and `lbase import` take SQLite, libSQL and DuckDB files up to
  1 GB. SQL dumps and other backups keep the 100 MB limit.
- `lbase promote` prints a warning when an imported SQLite file has tables that
  cannot be written to, or may be missing its newest rows.

### Fixed

- `lbase promote` states the real idle time before a free database sleeps. It said
  an hour.

## 2.10.1

### Fixed

- `lbase promote ./app.db` now says that your databases need an update before it
  creates one, when the databases you already run show it. It used to create an
  empty database first.
- The code it prints for a local SpinDB database shows the real path of the file,
  or a marked placeholder, instead of a made-up `./dev.db`.

## 2.10.0

### Added

- `lbase promote` accepts a local SpinDB libSQL container.
- `lbase promote ./app.db --write-env` writes the new URL and token to
  `.env.production.local`, under the names your app already uses, or
  `LIBSQL_URL` and `LIBSQL_AUTH_TOKEN` when it finds none. Your local `.env` is
  not changed.

### Changed

- **`lbase promote ./app.db` now creates a libSQL database.** It used to create
  the SQLite engine that speaks the Postgres wire. Scripts that rely on that, or
  on `--write-env` setting `DATABASE_URL`, need `--target pgsqlite`, which works
  as before. A local SpinDB SQLite container follows the same rule.
- `lbase promote` refuses a source over 100 MB before it creates anything. It
  used to create the database first and then fail.

## 2.9.0

### Added

Move off Turso in one command:

```bash
lbase migrate --source turso --create my-app --write-env
```

`--create <name>` checks the source first, then creates a cloud libSQL database
and imports into it, so a wrong URL or token never leaves an empty database
behind. `--write-env` writes the new URL and token to `.env.production.local`
under the names your app already uses (`TURSO_DATABASE_URL`,
`TURSO_AUTH_TOKEN`), or `LIBSQL_URL` and `LIBSQL_AUTH_TOKEN` when it finds none.
Your local `.env` is not changed. Both work for `cloudflare-d1` too.

### Changed

`lbase migrate` from Turso or Cloudflare D1 now exits 1 when a row count changed
in the source during the copy, or when the copy's row counts do not match. It
used to report the migration as complete and mention the problem only in the
report. Rows edited in place during the copy are not detected.

### Fixed

- `lbase migrate` says so when the source rejects its own token or key. It used
  to say that your Layerbase API key was invalid.
- `lbase promote` and `lbase import` accept a closed SQLite database that uses
  `journal_mode=PERSIST` on a machine with no snapshot tool. The leftover
  `-journal` file was read as unfinished changes.

## 2.8.2

### Fixed

`lbase promote` and `lbase import` no longer lose recent rows from a SQLite
database in WAL mode. The newest rows of such a database live in a `-wal` file
beside it, and only the main file was uploaded. The CLI now uploads a consistent
snapshot, which works while your app is running and never changes your file. This
covers local SpinDB SQLite containers too. When a complete copy cannot be made,
and for a DuckDB file with a `.wal` beside it, the command stops and says what to
do instead of uploading an incomplete file.

If you promoted or imported a SQLite or DuckDB file with an earlier version while
an app had it open, compare row counts with your local copy.

## 2.8.1

### Changed

The README now covers `lbase repo init` with Local Mode and Mirror Mode, the
`branch init`, `branch sync` and `branch status` commands for databases that
follow your git branches, and `list --was-running` with `start --was-running`
for bringing databases back after a restart.

## 2.8.0

### Added

`layerbase repo init`: a walkthrough that ties local databases to your git
branches. Every `git checkout` puts the matching database live on one stable
port, so your `DATABASE_URL` never changes. Pick Local Mode (your local staging
database is the primary) or Mirror Mode (production and staging each get a
database), use an existing local database, create one, or clone one of your
Layerbase databases to start from. A diagram of the branch flow updates as you
answer, and the confirm screen shows the equivalent `spindb branch init`
command for scripting. Requires spindb 0.79.0 or newer.

## 2.7.1

### Fixed

`layerbase` no longer crashes at startup with `'react' does not provide an
export named 'useEffectEvent'` when it is installed globally with pnpm next to
another CLI that uses an older React. The CLI now ships with its own copy of
Ink and React built in, so it installs no dependencies at all.

## 2.7.0

### Added

`lbase psql`, `lbase mysql` and `lbase redis-cli` with no database argument
list the databases that client can open and let you pick one, then connect
with no password to copy. A script without a terminal still gets the usage
error instead of a prompt.

## 2.6.2

### Fixed

`lbase promote` checks for an API key before it does anything. In the rare case
where a browser login could not save one, it now explains how to get a key
instead of creating an empty database and then failing the import.

Corrected the 2.6.1 README, which said promote needs a manually created API
key. A normal `lbase login` saves one for you.

## 2.6.1

### Changed

Redesigned the README with a banner, a plain summary and a Quick Start that
saves the API key `promote` needs. Documented spindb's separate license and
Node.js requirement, and updated the package description. Refreshed the bundled
agent skill from layerbase.com. No command behavior changes.

## 2.6.0

### Added

`lbase cloud create --server <value>` and `lbase promote --server <value>`
choose the server a new database is created on: `shared`, or a dedicated server
id. Without it the team's default server is used (set at
https://layerbase.com/cloud/team-settings#default-server), then shared on a
paid shared plan, or the team's only dedicated server. A create that needs a
choice, or names a server that is not accepting databases or does not exist,
is refused with the server's message, the servers you can pass and the settings
link, and exits `8`. `--json` adds `serverOptions` and `settingsUrl` to the
error object. A briefly unavailable server exits `5`. Omitting `--server`
sends the same request as before.

In `lbase tui`, pressing `n` on the Cloud tab now opens a cloud create form
(with an API key signed in). When the team can create on more than one server,
the form has a server step: tab to it and use left and right to choose. It
starts on the team's default server; a server that is not accepting new
databases is listed with its reason and cannot be chosen, and when the team
has no default you pick one before the create is sent. With one option the step
is skipped. A Layerbase server without the server list behaves as before.

## 2.5.2

### Changed

The agent skill bundled for offline use by `lbase agent init` matches the one
served at https://layerbase.com/skill.md again. It now says that TigerBeetle
runs only on dedicated servers, that instant copy-on-write branches need
Branching turned on for the database, how the Custom tier works, and that MySQL
wakes in about 9 seconds and MariaDB in about 3, measured in production. The 30
second connect-timeout advice stays.

## 2.5.1

### Fixed

Quitting `lbase` (the database browser) with `q`, `Esc Esc` or Ctrl+C now
clears the screen, so the terminal looks like the app has exited instead of
leaving its last frame behind. Leaving spindb's menu through `lbase spindb`
(Exit or Ctrl+C) clears it the same way. A spindb command stopped with Ctrl+C
now exits 130, as it does when run directly, instead of 0.

## 2.5.0

### Added

`lbase cloud create --region <region>` chooses where the database runs, for
example `eu-west`. Omit it for the default. The server owns the region list: an
unknown region is refused with the regions you can use, and a region your plan
cannot use is refused with what to do instead. The CLI prints either message
as-is.

### Changed

`lbase cloud create` (and the create step of `promote`) now goes through
layerbase.com, so a CLI database is placed exactly like a dashboard one and the
same account checks apply. It works with a browser login as well as an API key.
Against a server that does not offer this yet, a key-authenticated create falls
back to the previous direct create, except with `--region`, which then fails
with a clear message instead of being ignored.

`cloud ls`, name lookups and every per-database command (`delete`, `start`,
`stop`, `branch`, `import`, `connect` and the rest) now reach a database
wherever it runs. With only an API key, `cloud ls` also lists databases from
every location, and a per-database call the API host does not recognize is
retried through layerbase.com with the same key.

## 2.4.0

### Added

`lbase cloud pooler sync-users <db>` lets users created in SQL (`CREATE USER`,
or `CREATE ROLE ... LOGIN`) connect through the pooled connection string. They
already work on the direct connection string; run this after creating or
changing them. No password is sent, and synced users survive restarts and
wakes. The output lists synced users, skipped users and warnings, each with the
exact fix. When a pooler has not taken the users yet, a warning says they will
apply when it next starts or on a retry, and the command still exits `0`
(`--json` reports `"applied": false`). PostgreSQL, MySQL and MariaDB only.

`--json` error output now includes `retryAfterSeconds` when the cloud sends it.

## 2.3.1

### Changed

The release version check now reads the `package.json` version as data and
compares it with the published version using semver, rejecting a version that
is not a single-line semver string. No CLI behavior changes.

## 2.3.0

### Added

`lbase cloud create` and `lbase promote` now show a capacity warning when your
account container or its server is under memory or storage pressure. The
warning lists the usage the cloud reports (for example, memory at 84% with a
75% warning threshold) and explains the risk of adding another database there.

- In a terminal, an arrow-key prompt asks whether to proceed or cancel.
- `--accept-capacity-risk` proceeds after printing the warning.
- In a non-interactive run (no terminal, or `--json`) without the flag, nothing
  is created and the command exits with the new exit code `7`, with a hint to
  re-run with `--accept-capacity-risk`.

A refused create is sent again at most once, and only after the risk is
accepted. Other `409` refusals keep exit code `5` and their "try again" message.
Every CLI create now tells the cloud it can show this warning; older cloud
builds ignore that and behave as before. In `lbase tui`, a refused create shows
the usage and the `cloud create` command that accepts the risk.

## 2.2.1

### Changed

Agent instructions (`CLAUDE.md`, `AGENTS.md`) now point at GitHub issues and the
Ecosystem tracker project, and route CLI issues to `layerbase-cli`. No code
changes.

## 2.2.0

### Changed

Bare `layerbase` (or `lbase`) with no arguments opens the database browser
(`layerbase tui`) instead of the spindb menu when both stdin and stdout are
terminals (TTYs). The spindb menu stays at `layerbase spindb`. Unregistered
commands, such as `lbase create` and `lbase list`, still forward to spindb
verbatim. When either stream is not a terminal, a no-argument run prints the
help and exits 0.

## 2.1.0

### Added

`layerbase tui` (and `lbase tui`) is an interactive browser for local spindb
databases and Layerbase cloud databases. Bare `layerbase` with no arguments
still opens the spindb menu, and `chat` is unchanged.

The browser lists databases and branches on Local and Cloud tabs. Enter or
Space opens the actions for the selected database. Shift+Tab starts or stops
it, and the row shows a working state until that finishes.

Local actions are connect, start, stop, branch, copy the connection string,
and open Layerbase Desktop when that app is installed. If the configured port
is already taken, start moves the database to a free port and names the
database that holds the old one. If the pinned engine binaries are missing,
it asks to download that version and then start.

Cloud actions are connect, start, stop, wake, hibernate, branch, copy the
connection string, open the database in Layerbase Web, and open the web query
IDE. Wake is offered on a paid plan. Cloud start, stop, wake, and hibernate
need an API key. Sign-in is the existing browser login or a pasted API key,
and the footer shows which credential is in use. The connection string is
copied to the clipboard and is not printed.

### Changed

`layerbase cloud ls` includes databases on dedicated servers when a browser
login is stored, not only the shared host. Connection info for one of those
databases is read through the web app when that login exists.

## 2.0.1

### Changed

The local database menu opened through `layerbase` / `lbase` is now titled
"Layerbase - Local Database Manager" instead of "SpinDB - Local Database
Manager". The CLI sets `SPINDB_BRAND=Layerbase` for the spindb process it
spawns; spindb 0.69.6 or newer reads it, and an older spindb ignores it and
keeps its own title. Nothing else about the passthrough changed.

## 2.0.0

A major version because the change below alters what `--json` returns: a script
that read a password or connection string out of it stops working until it opts
back in. Nothing else about the command surface changed.

### Changed (breaking for scripts that read a credential out of `--json`)

Cloud database credentials now print redacted:

```
postgresql://shop:****@fjord.layerbase.dev:5432/shop
```

Two kinds of value are covered, and the second is the one that matters most:

- **Connection strings**, wherever the CLI prints one - `cloud ls --json` (the
  case in [#53](https://github.com/Layerbase-LLC/layerbase-cli/issues/53)),
  `cloud create`, `cloud branch`, `promote`, `cloud connect --print`, and any
  error message that echoes one back.
- **The discrete credential fields the cloud returns beside them**: `password`,
  and the `restToken` (Redis/Valkey) and `psPassword` (MySQL/MariaDB) fields,
  which are the SAME password under another key. Masking only the connection
  string would have printed a mask directly above a working credential, which
  reads as safe and is not.

Redaction happens at the output boundary, so a command has to opt IN to printing
a credential rather than opt out of leaking one.

**If a script read a password or token out of `--json`**, add `--show-secrets`
(alias `--reveal`) to that invocation, or switch it to `layerbase cloud
connection-string <db> --json`, which is unchanged.

`cloud connection-string` (alias `url`) is the deliberate exception and still
prints in full with no flag: its entire contract is handing you the credential
to pipe somewhere, and it is the command the rest of the CLI points at when
someone genuinely needs the password.

Only the credential is replaced. The scheme, user, host, port, database and
query survive, and so do `restUrl` / `psUrl` / `psUsername`, so a redacted
payload still identifies which database on which box a script was pointed at. A
credential the cloud deliberately withheld arrives as an empty string and stays
one - a mask there would claim a password that was never issued.

**Scope.** This is about what the LAYERBASE CLI prints about CLOUD databases.
Bare commands (`ls`, `create`, `connect`, ...) forward to your local spindb
install verbatim and this CLI never sees their output, so local database
credentials are unaffected.

### Added

- `--show-secrets` (alias `--reveal`), which prints credentials in full. It is
  documented in `layerbase --help` and `layerbase cloud` help, and honored by
  `cloud connect --print` as well as the `--json` surfaces.
