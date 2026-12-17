# layerbase-cli

The branded `layerbase` npm CLI. An Ink/React CLI that is a **drop-in
replacement for [spindb](https://github.com/robertjbass/spindb)** locally, plus
a cloud account layer. Bins: `layerbase` and `lbase`; opt-in `lb` via
`layerbase alias`. Published to npm via **OIDC trusted publishing on push to
`main`** (`dist/` is gitignored, `prepack` builds it). The version-check
workflow blocks PRs to `main` unless `package.json` version > the published one.

## The core contract (do NOT break)

**The bare command namespace belongs to spindb.** Any first token that is not a
registered layerbase verb forwards to the local spindb CLI **verbatim**: raw
`process.argv` slice, flags included, stdio inherited, exit code propagated.

- Bare `lbase` with no args (TTY) opens the database browser (`lbase tui`).
  Non-TTY no-args prints the unified help and exits 0 (never hang a prompt
  in CI). `lbase spindb` opens spindb's menu. Any other first token that is
  not a registered layerbase verb still forwards to spindb.
- Registered bare verbs are ONLY: `login`, `logout`, `whoami`, `psql`, `mysql`,
  `redis-cli`, `alias`, `chat`, `tui`, `cloud`, `agent`, `migrate`, `import`,
  `promote`, `repo`, `spindb`, `help`. This list lives in `src/lib/commands.ts`
  (`registeredCommandNames()`) - the single source of truth cli.tsx gates the
  fallthrough on.

## Cloud namespace rule

All cloud database verbs live under `lbase cloud <verb>`: `ls`, `connect`,
`clone`, `connection-string` (accepts `url` as a sub-alias). **New cloud
functionality MUST go under `cloud`, or be proven collision-free against
`spindb --help` INCLUDING aliases before claiming a bare verb.**
`scripts/check-spindb-collisions.ts` enforces this in the `pnpm check` chain -
keep it green, never delete it. (`help` is a deliberate, exempted overlap:
layerbase renders unified help; `lbase spindb help` / `lbase <cmd> --help` still
reach spindb.)

## Parser mechanics (why they are this way)

`src/cli.tsx` is the **single dispatch point**: a pre-meow raw-argv interception.
- meow runs with `autoHelp` / `autoVersion` **disabled**. Forwarded commands
  must NEVER pass through meow - it eats/reorders flags (the 0.4.2 bug silently
  turned `create x --engine sqlite` into a postgres container). Only genuinely
  layerbase-owned commands reach meow.
- `--version` / `-v` (flag, first token) = **layerbase's** version; `lbase
  version` (no dashes) = **spindb's** version command, by design. Same split for
  `--help` (unified) vs `lbase <cmd> --help` (spindb's).
- Version is read from `package.json` via `src/lib/version.ts` - never hardcode
  it. It also feeds the `layerbase-cli/<version>` User-Agent below.

## chat

`lbase chat` is the Ink interactive console, planned to evolve into an AI chat
console - keep the name and describe it as "interactive console" in copy (not
"cloud console"). A bare launch opens `tui`. `chat` stays the account console.
Inside it, `/ls` `/connect` `/clone` keep their CLOUD meaning.

## Cloud API

`src/lib/cloud-api.ts` is the shared client. Every request sends a
`layerbase-cli/<version>` User-Agent, and the cloud's structured request logger
records it as of the 2026-08-13 deploy, so CLI traffic is separable from the
desktop app and the dashboard in the server logs - keep sending it. (Before that
deploy the header was sent but dropped unread, so nothing older than 2026-08-13
has User-Agent attribution to query.)

Creates additionally carry an optional `source: { via, kind }` block, built by
`buildCreateDatabaseBody` and stored cloud-side as `created_via` /
`created_source_kind`: `{ via: 'promote', kind: <source kind> }` from
`promote.ts`, `{ via: 'cli' }` from `cloud-write.ts`. **HARD PII RULE: `kind` is
a bare slug ('sqlite', 'duckdb', 'sql-dump', 'spindb') and NEVER a filesystem
path, a filename, or a local container name.** Both halves are checked against
`/^[a-z0-9_-]{1,32}$/` before they are sent and dropped when they fail. It is
metrics metadata only, fire and forget: an older cloud build ignores the key,
and a create must never fail over provenance.

Creates go to the web app (`POST /api/cli/databases`, key or browser login),
which places the database and runs the dashboard's account checks; `--region`
is passed through and validated there only, never in the CLI. A web app
without that route answers 404/405, and a key create then falls back to the
direct `/v1/databases` (never with `--region`). A per-database `/v1` call that
the API host answers 404 is retried at `/api/cli/v1/databases/...` on the web
app with the same key, which routes it to wherever the database runs.

Auth is a 30-day JWT via the browser loopback flow
(`src/lib/browser-login.ts`), mirroring layerbase-desktop.

## Issue tracking

The local `tracker.md` is retired as an issue tracker. Concerns now live in GitHub issues on the [Ecosystem tracker](https://github.com/orgs/Layerbase-LLC/projects/1) project. Search open and closed issues in `Layerbase-LLC/layerbase-cloud`, `Layerbase-LLC/layerbase` and `Layerbase-LLC/layerbase-cli` before filing, and update the canonical issue instead of appending to `~/dev/layerbase-cloud/tracker.md` (now a read-only legacy index plus Module Sync and Risks & Watchlist). File web-only concerns in `layerbase`, CLI concerns in `layerbase-cli`, and everything else in `layerbase-cloud`; apply the `tracker` label, add the issue to the project, and set Status, Priority and every affected Surface. `layerbase-cli` is a public repository, so anyone can read its issues: keep them to what a CLI user could see (commands, behavior, error output), and put anything internal, such as server names, internal endpoints, infrastructure details or incident notes, in a private `layerbase-cloud` issue instead. Keep customer data and secrets out of issues.

## Process

- Merge flow: feature -> `dev` -> `main`. A push to `main` publishes to npm;
  **Bob merges `dev` -> `main`**. Bump `package.json` version for any release PR.
- `skills/layerbase/SKILL.md` (the offline fallback for `lbase agent init`) is
  never edited by hand: the source of truth is the web repo's
  `lib/agents/skill.md`, served at https://layerbase.com/skill.md. Before a
  release PR run `pnpm sync:skill --check`, and `pnpm sync:skill` if it differs
  (set `LAYERBASE_SKILL_URL` to a preview deploy when the web change is not on
  layerbase.com yet).
- `spindb` on PATH matters for local verification (currently 0.59.0).
- Test changes by RUNNING the built `dist/cli.js` from a **clean empty
  directory** - spindb scans the cwd for sqlite/duckdb files and can prompt or
  crash in non-TTY from a dirty dir. Always clean up throwaway containers and
  verify against `spindb list` directly (check both sources of truth).

## Style

TypeScript; `type`, never `interface`; prettier with no semicolons and single
quotes; kebab-case file names. **No em/en dashes anywhere** (code, comments,
docs, strings) - use a hyphen, colon, or comma.
