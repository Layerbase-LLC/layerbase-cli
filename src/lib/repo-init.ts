// Pure pieces of `lbase repo init`: the answers the walkthrough collects, the
// `spindb branch init` argv they become, and the branch-flow diagram drawn at
// every step. spindb owns all database logic; the wizard only builds argv.

export type BranchMode = 'local' | 'mirror'
export type OnSwitch = 'stop' | 'delete'

export type RepoInitSource =
  | { kind: 'existing' }
  | { kind: 'create'; engine: string; port?: string }
  | { kind: 'cloud'; dbRef: string; label: string }

export type RepoInitAnswers = {
  mode?: BranchMode
  source?: RepoInitSource
  // The base container name. Required: the existing container's name, or the
  // name for the one being created or cloned.
  name?: string
  stagingBranch?: string
  productionBranch?: string
  forkFrom?: string
  onSwitch?: OnSwitch
  resetStagingOnNewFeature?: boolean
  writeEnv?: boolean
}

export type CompleteAnswers = Required<
  Pick<
    RepoInitAnswers,
    'mode' | 'source' | 'name' | 'stagingBranch' | 'onSwitch'
  >
> &
  RepoInitAnswers

// spindb's container-name rule (containerManager.isValidName).
export function isValidContainerName(name: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)
}

// Same transform spindb uses for the per-branch container suffix.
export function sanitizeBranchName(gitBranch: string): string {
  const cleaned = gitBranch
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'branch'
}

// The `spindb branch init` arguments for a finished walkthrough. A cloud source
// is cloned into the container first, so here it is an existing container.
export function buildBranchInitArgs(answers: CompleteAnswers): string[] {
  const args = ['branch', 'init', answers.name, '--mode', answers.mode]
  args.push('--staging-branch', answers.stagingBranch)
  if (answers.productionBranch) {
    args.push('--production-branch', answers.productionBranch)
  }
  if (answers.mode === 'mirror') {
    if (answers.forkFrom) args.push('--fork-from', answers.forkFrom)
    if (answers.resetStagingOnNewFeature) {
      args.push('--reset-staging-on-new-feature')
    }
  }
  args.push('--on-switch', answers.onSwitch)
  if (answers.source.kind === 'create') {
    args.push('--engine', answers.source.engine)
    if (answers.source.port) args.push('--port', answers.source.port)
  }
  args.push('--json')
  return args
}

// The shell-ready command shown on the confirm screen, so the same setup can
// be scripted. Arguments are quoted only when they need it.
export function formatCommand(args: string[]): string {
  return ['spindb', ...args.filter((a) => a !== '--json')]
    .map((a) =>
      /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`,
    )
    .join(' ')
}

// Which container a git branch uses, mirroring spindb's containerNameForBranch.
function dbFor(answers: RepoInitAnswers, base: string, branch: string): string {
  if (branch === answers.productionBranch) return base
  if (branch === answers.stagingBranch && answers.mode !== 'mirror') return base
  return `${base}__${sanitizeBranchName(branch)}`
}

// The branch-flow diagram, redrawn from whatever has been answered so far.
// Unknown parts show as placeholders so the shape is visible from step one.
export function branchDiagram(answers: RepoInitAnswers): string[] {
  const mode = answers.mode ?? 'local'
  const base = answers.name || '<database>'
  const staging = answers.stagingBranch ?? '<staging>'
  const lines: string[] = []

  if (mode === 'local') {
    const production = answers.productionBranch
    const label = `${base}  (local staging, the primary)`
    if (production) {
      const width = Math.max(production.length, staging.length)
      lines.push(`  ${production.padEnd(width)} ─┐`)
      lines.push(`  ${staging.padEnd(width)} ─┴─▶ ${label}`)
    } else {
      lines.push(`  ${staging} ──▶ ${label}`)
    }
    lines.push(`  other branches ──fork──▶ ${base}__<branch>`)
  } else {
    const production = answers.productionBranch ?? '<production>'
    const stagingDb = answers.stagingBranch
      ? dbFor({ ...answers, mode }, base, staging)
      : `${base}__<staging>`
    const width = Math.max(production.length, staging.length)
    lines.push(`  ${production.padEnd(width)} ──▶ ${base}  (production)`)
    lines.push(
      `  ${staging.padEnd(width)} ──▶ ${stagingDb}  (forked from ${base})`,
    )
    const parentBranch = answers.forkFrom ?? answers.stagingBranch
    const parent = parentBranch
      ? dbFor({ ...answers, mode }, base, parentBranch)
      : stagingDb
    lines.push(`  other branches ──fork──▶ ${base}__<branch>  (from ${parent})`)
    if (answers.resetStagingOnNewFeature) {
      lines.push(`  new branch: ${stagingDb} is reset from ${base} first`)
    }
  }

  const onSwitch = answers.onSwitch ?? 'stop'
  lines.push(
    onSwitch === 'delete'
      ? '  leaving a branch: its database is deleted (feature branches only)'
      : '  leaving a branch: its database is stopped',
  )
  return lines
}

export const REPO_INIT_HELP = `Usage: layerbase repo init

Interactive walkthrough that ties local databases to your git branches: every
git checkout puts the matching database live on one stable port, so your
DATABASE_URL never changes. Needs a terminal and a git repository.

Modes:
  Local (default)  Your local staging database is the primary. Checking out
                   production locally reuses it; every other branch forks from it.
  Mirror           Production branch -> base database, staging branch -> its own
                   database, feature branches fork from a parent you pick.

Everything the walkthrough does is scriptable with spindb directly:
  spindb branch init <name> [--engine <engine>] [--mode local|mirror]
    [--staging-branch <b>] [--production-branch <b>] [--fork-from <b>]
    [--on-switch stop|delete] [--reset-staging-on-new-feature] [--json]

Commit .spindb/branch.json; teammates run \`spindb branch hooks install\` after cloning.`
