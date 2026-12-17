import { spawnSync } from 'node:child_process'
import { basename, join } from 'node:path'
import { useState, type ReactNode } from 'react'
import { Box, Text, render, useApp, useInput } from 'ink'
import { ACCENT, Header } from '@/ui/brand'
import { Menu, type MenuItem } from '@/ui/menu'
import { listDatabases, type CloudDatabase } from '@/lib/cloud-api'
import { branchHint } from '@/lib/database-list'
import { captureSpindb, parseLastJson, spindbOnPath } from '@/lib/run-spindb'
import { runClone } from '@/commands/clone'
import { writeEnvAssignment } from '@/lib/env-file'
import { forOutput } from '@/lib/cli-output'
import { engineLabel, isFileEngine, LOCAL_ENGINES } from '@/tui/engines'
import {
  branchDiagram,
  buildBranchInitArgs,
  formatCommand,
  isValidContainerName,
  REPO_INIT_HELP,
  type CompleteAnswers,
  type RepoInitAnswers,
} from '@/lib/repo-init'

type LocalContainer = { name: string; engine: string; port: number }

type RepoContext = {
  repoRoot: string
  currentBranch: string
  branches: string[]
  containers: LocalContainer[]
  // null when not signed in or the cloud list failed: the clone option hides.
  cloud: CloudDatabase[] | null
}

function git(cwd: string, args: string[]): string | null {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

async function loadContainers(): Promise<LocalContainer[]> {
  const listed = await captureSpindb(['list', '--json'])
  if (listed.code !== 0) return []
  try {
    const parsed: unknown = JSON.parse(listed.stdout)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (c): c is LocalContainer =>
          typeof c?.name === 'string' &&
          typeof c?.engine === 'string' &&
          !isFileEngine(c.engine) &&
          typeof c?.port === 'number' &&
          c.port > 0,
      )
      .map((c) => ({ name: c.name, engine: c.engine, port: c.port }))
  } catch {
    return []
  }
}

async function loadCloud(): Promise<CloudDatabase[] | null> {
  try {
    const databases = await listDatabases()
    return databases.filter((db) => !isFileEngine(db.engine))
  } catch {
    return null
  }
}

// ---- walkthrough steps ----

type StepId =
  | 'mode'
  | 'source'
  | 'existing'
  | 'cloud'
  | 'engine'
  | 'name'
  | 'port'
  | 'staging'
  | 'production'
  | 'forkFrom'
  | 'forkFromOther'
  | 'onSwitch'
  | 'reset'
  | 'env'
  | 'confirm'

const STEP_ORDER: StepId[] = [
  'mode',
  'source',
  'existing',
  'cloud',
  'engine',
  'name',
  'port',
  'staging',
  'production',
  'forkFrom',
  'forkFromOther',
  'onSwitch',
  'reset',
  'env',
  'confirm',
]

function stepApplies(
  id: StepId,
  a: RepoInitAnswers,
  forkOther: boolean,
): boolean {
  const kind = a.source?.kind
  switch (id) {
    case 'existing':
      return kind === 'existing'
    case 'cloud':
      return kind === 'cloud'
    case 'engine':
    case 'port':
      return kind === 'create'
    case 'name':
      return kind === 'create' || kind === 'cloud'
    case 'forkFrom':
    case 'reset':
      return a.mode === 'mirror'
    case 'forkFromOther':
      return a.mode === 'mirror' && forkOther
    default:
      return true
  }
}

// Mirror asks production first (it is the base); Local asks staging first.
function orderedSteps(a: RepoInitAnswers): StepId[] {
  if (a.mode !== 'mirror') return STEP_ORDER
  const order: StepId[] = STEP_ORDER.filter((s) => s !== 'production')
  order.splice(order.indexOf('staging'), 0, 'production')
  return order
}

function TextStep(props: {
  initial: string
  placeholder?: string
  validate: (value: string) => string | null
  onSubmit: (value: string) => void
}) {
  const [value, setValue] = useState(props.initial)
  const [error, setError] = useState<string | null>(null)
  useInput((input, key) => {
    if (key.return) {
      const message = props.validate(value.trim())
      if (message) setError(message)
      else props.onSubmit(value.trim())
      return
    }
    if (key.backspace || key.delete) {
      setValue((v) => v.slice(0, -1))
      setError(null)
      return
    }
    if (key.escape || key.upArrow || key.downArrow || key.tab) return
    if (input && !key.ctrl && !key.meta) {
      setValue((v) => v + input)
      setError(null)
    }
  })
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={ACCENT}>{'❯ '}</Text>
        {value ? (
          <Text>{value}</Text>
        ) : (
          <Text dimColor>{props.placeholder ?? ''}</Text>
        )}
        <Text inverse> </Text>
      </Box>
      {error ? <Text color="red">{error}</Text> : null}
      <Box marginTop={1}>
        <Text dimColor>Enter to continue {'·'} Esc to go back</Text>
      </Box>
    </Box>
  )
}

function Wizard(props: {
  context: RepoContext
  onDone: (answers: CompleteAnswers | null) => void
}) {
  const { context } = props
  const { exit } = useApp()
  const [answers, setAnswers] = useState<RepoInitAnswers>({})
  const [forkOther, setForkOther] = useState(false)
  const [history, setHistory] = useState<
    { step: StepId; answers: RepoInitAnswers }[]
  >([])
  const [step, setStep] = useState<StepId>('mode')

  function finish(result: CompleteAnswers | null): void {
    props.onDone(result)
    exit()
  }

  function advance(next: RepoInitAnswers): void {
    const order = orderedSteps(next)
    let i = order.indexOf(step) + 1
    while (i < order.length && !stepApplies(order[i]!, next, forkOther)) i += 1
    setHistory((h) => [...h, { step, answers }])
    setAnswers(next)
    setStep(order[i] ?? 'confirm')
  }

  function advanceWithForkOther(next: RepoInitAnswers, other: boolean): void {
    setForkOther(other)
    const order = orderedSteps(next)
    let i = order.indexOf(step) + 1
    while (i < order.length && !stepApplies(order[i]!, next, other)) i += 1
    setHistory((h) => [...h, { step, answers }])
    setAnswers(next)
    setStep(order[i] ?? 'confirm')
  }

  useInput((_input, key) => {
    if (!key.escape) return
    const previous = history.at(-1)
    if (!previous) return
    setHistory((h) => h.slice(0, -1))
    setAnswers(previous.answers)
    setStep(previous.step)
  })

  const mirror = answers.mode === 'mirror'
  const has = (branch: string) => context.branches.includes(branch)
  const guessProduction = has('main') ? 'main' : has('master') ? 'master' : ''
  const guessStaging = has('dev')
    ? 'dev'
    : has('develop')
      ? 'develop'
      : context.currentBranch

  let title = ''
  let body: ReactNode = null
  const branchName = (value: string) =>
    value && !/\s/.test(value) ? null : 'Enter a git branch name.'

  switch (step) {
    case 'mode':
      title = 'How should your databases follow your branches?'
      body = (
        <Menu
          items={[
            {
              label: 'Local Mode',
              value: 'local',
              hint: 'recommended: your local staging DB is the primary',
            },
            {
              label: 'Mirror Mode',
              value: 'mirror',
              hint: 'production and staging each get a database',
            },
          ]}
          onSelect={(v) =>
            v === 'quit'
              ? finish(null)
              : advance({ ...answers, mode: v as 'local' | 'mirror' })
          }
        />
      )
      break
    case 'source': {
      title = mirror
        ? 'Which database is your production copy (the base)?'
        : 'Which database is your local staging database (the base)?'
      const items: MenuItem[] = []
      if (context.containers.length > 0) {
        items.push({
          label: 'Use an existing local database',
          value: 'existing',
        })
      }
      items.push({ label: 'Create a new local database', value: 'create' })
      if (context.cloud && context.cloud.length > 0) {
        items.push({
          label: 'Clone one of your Layerbase databases',
          value: 'cloud',
          hint: 'copies its data locally to start from',
        })
      }
      body = (
        <Menu
          items={items}
          onSelect={(v) => {
            if (v === 'quit') return finish(null)
            const source =
              v === 'existing'
                ? { kind: 'existing' as const }
                : v === 'create'
                  ? { kind: 'create' as const, engine: '' }
                  : { kind: 'cloud' as const, dbRef: '', label: '' }
            advance({ ...answers, source, name: undefined })
          }}
        />
      )
      break
    }
    case 'existing':
      title = 'Pick the local database:'
      body = (
        <Menu
          items={context.containers.map((c) => ({
            label: c.name,
            value: c.name,
            hint: `${engineLabel(c.engine)} on port ${c.port}`,
          }))}
          onSelect={(v) =>
            v === 'quit' ? finish(null) : advance({ ...answers, name: v })
          }
        />
      )
      break
    case 'cloud':
      title = 'Pick the Layerbase database (or branch) to clone:'
      body = (
        <Menu
          items={(context.cloud ?? []).map((db) => ({
            label: db.name,
            value: db.id,
            hint: [engineLabel(db.engine), branchHint(db)]
              .filter(Boolean)
              .join(', '),
          }))}
          onSelect={(v) => {
            if (v === 'quit') return finish(null)
            const db = context.cloud?.find((d) => d.id === v)
            advance({
              ...answers,
              source: { kind: 'cloud', dbRef: v, label: db?.name ?? v },
            })
          }}
        />
      )
      break
    case 'engine':
      title = 'Which engine?'
      body = (
        <Menu
          items={LOCAL_ENGINES.filter((e) => !isFileEngine(e)).map((e) => ({
            label: engineLabel(e),
            value: e,
          }))}
          onSelect={(v) =>
            v === 'quit'
              ? finish(null)
              : advance({ ...answers, source: { kind: 'create', engine: v } })
          }
        />
      )
      break
    case 'name':
      title =
        answers.source?.kind === 'cloud'
          ? 'Name for the local copy (the base database):'
          : 'Name for the new database:'
      body = (
        <TextStep
          key="name"
          initial=""
          placeholder="e.g. myapp"
          validate={(v) =>
            !isValidContainerName(v)
              ? 'Use a letter first, then letters, digits, - or _.'
              : context.containers.some((c) => c.name === v)
                ? `"${v}" already exists. Go back and pick it as an existing database, or choose another name.`
                : null
          }
          onSubmit={(v) => advance({ ...answers, name: v })}
        />
      )
      break
    case 'port':
      title = 'Stable port (Enter for the engine default):'
      body = (
        <TextStep
          key="port"
          initial=""
          placeholder="auto"
          validate={(v) =>
            v === '' || (/^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536)
              ? null
              : 'Enter a port number between 1 and 65535, or leave it empty.'
          }
          onSubmit={(v) =>
            advance({
              ...answers,
              source: {
                kind: 'create',
                engine:
                  answers.source?.kind === 'create'
                    ? answers.source.engine
                    : '',
                ...(v ? { port: v } : {}),
              },
            })
          }
        />
      )
      break
    case 'staging':
      title = mirror
        ? 'Staging branch (gets its own database):'
        : 'Staging branch (uses the base database):'
      body = (
        <TextStep
          key="staging"
          initial={mirror ? guessStaging : context.currentBranch}
          validate={(v) =>
            branchName(v) ??
            (mirror && v === answers.productionBranch
              ? 'Staging must differ from production in Mirror Mode.'
              : null)
          }
          onSubmit={(v) => advance({ ...answers, stagingBranch: v })}
        />
      )
      break
    case 'production':
      title = mirror
        ? 'Production branch (uses the base database):'
        : 'Production branch (optional; Enter with no name to skip). Checking it out locally reuses the staging database:'
      body = (
        <TextStep
          key="production"
          initial={
            guessProduction && guessProduction !== answers.stagingBranch
              ? guessProduction
              : ''
          }
          placeholder={mirror ? 'main' : 'none'}
          validate={(v) => (mirror || v ? branchName(v) : null)}
          onSubmit={(v) =>
            advance({
              ...answers,
              productionBranch:
                v && v !== answers.stagingBranch ? v : undefined,
            })
          }
        />
      )
      break
    case 'forkFrom':
      title = 'New branches fork their database from:'
      body = (
        <Menu
          items={[
            {
              label: `Staging (${answers.stagingBranch})`,
              value: 'staging',
              hint: 'recommended',
            },
            {
              label: `Production (${answers.productionBranch})`,
              value: 'production',
            },
            { label: 'Another branch', value: 'other' },
          ]}
          onSelect={(v) => {
            if (v === 'quit') return finish(null)
            if (v === 'other') {
              advanceWithForkOther(answers, true)
              return
            }
            advanceWithForkOther(
              {
                ...answers,
                forkFrom:
                  v === 'production'
                    ? answers.productionBranch
                    : answers.stagingBranch,
              },
              false,
            )
          }}
        />
      )
      break
    case 'forkFromOther':
      title = 'Branch to fork new databases from:'
      body = (
        <TextStep
          key="forkFromOther"
          initial=""
          placeholder="e.g. release"
          validate={branchName}
          onSubmit={(v) => advance({ ...answers, forkFrom: v })}
        />
      )
      break
    case 'onSwitch':
      title = 'When you switch away from a branch, its database is:'
      body = (
        <Menu
          items={[
            {
              label: 'Stopped',
              value: 'stop',
              hint: 'recommended: data kept, back instantly',
            },
            {
              label: 'Deleted',
              value: 'delete',
              hint: 'feature branches only; fresh fork next time',
            },
          ]}
          onSelect={(v) =>
            v === 'quit'
              ? finish(null)
              : advance({ ...answers, onSwitch: v as 'stop' | 'delete' })
          }
        />
      )
      break
    case 'reset':
      title = 'Reset staging from production on every new feature branch?'
      body = (
        <Menu
          items={[
            { label: 'No', value: 'no', hint: 'recommended' },
            {
              label: 'Yes',
              value: 'yes',
              hint: 'wipes staging data each time',
            },
          ]}
          onSelect={(v) =>
            v === 'quit'
              ? finish(null)
              : advance({ ...answers, resetStagingOnNewFeature: v === 'yes' })
          }
        />
      )
      break
    case 'env':
      title = 'Write DATABASE_URL to .env once? (it never changes after setup)'
      body = (
        <Menu
          items={[
            { label: 'No', value: 'no', hint: 'print it instead' },
            {
              label: 'Yes',
              value: 'yes',
              hint: 'adds or updates DATABASE_URL in .env',
            },
          ]}
          onSelect={(v) =>
            v === 'quit'
              ? finish(null)
              : advance({ ...answers, writeEnv: v === 'yes' })
          }
        />
      )
      break
    case 'confirm': {
      const complete = answers as CompleteAnswers
      title = 'Ready. This runs:'
      body = (
        <Box flexDirection="column">
          {complete.source.kind === 'cloud' ? (
            <Text>
              {'  '}clone {complete.source.label} into local database{' '}
              {complete.name}
            </Text>
          ) : null}
          <Text color={ACCENT}>
            {'  '}
            {formatCommand(buildBranchInitArgs(complete))}
          </Text>
          <Box marginTop={1}>
            <Menu
              items={[
                { label: 'Set it up', value: 'go' },
                { label: 'Cancel', value: 'quit' },
              ]}
              onSelect={(v) => finish(v === 'go' ? complete : null)}
            />
          </Box>
        </Box>
      )
      break
    }
  }

  return (
    <Box flexDirection="column">
      <Header subtitle="repo init" />
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="gray"
        paddingX={1}
        marginBottom={1}
      >
        <Text bold>
          {mirror ? 'Mirror Mode' : 'Local Mode'}
          <Text dimColor>
            {'  '}one live database at a time, on one stable port
          </Text>
        </Text>
        {branchDiagram(answers).map((line) => (
          <Text key={line}>{line}</Text>
        ))}
      </Box>
      <Text bold>{title}</Text>
      <Box marginTop={1} key={step}>
        {body}
      </Box>
    </Box>
  )
}

// ---- setup ----

function isGitIgnored(repoRoot: string, file: string): boolean {
  return (
    spawnSync('git', ['check-ignore', '-q', file], { cwd: repoRoot }).status ===
    0
  )
}

async function applySetup(
  context: RepoContext,
  answers: CompleteAnswers,
): Promise<number> {
  if (answers.source.kind === 'cloud') {
    const code = await runClone({
      dbRef: answers.source.dbRef,
      localName: answers.name,
    })
    if (code !== 0) return code
  }

  process.stdout.write(
    answers.source.kind === 'create'
      ? `Creating "${answers.name}" and setting up git branching (the first run can download database binaries)...\n`
      : 'Setting up git branching...\n',
  )
  const init = await captureSpindb(buildBranchInitArgs(answers))
  const initJson = parseLastJson(init.stdout)
  if (init.code !== 0) {
    const message =
      (initJson?.error as string | undefined) ??
      (init.stderr.trim() || 'spindb branch init failed')
    process.stderr.write(`${forOutput(message)}\n`)
    return init.code
  }

  const sync = await captureSpindb(['branch', 'sync', '--json'])
  const syncJson = parseLastJson(sync.stdout)
  if (sync.code !== 0) {
    const message =
      (syncJson?.error as string | undefined) ??
      (sync.stderr.trim() || 'spindb branch sync failed')
    process.stderr.write(
      `Branching is set up, but starting the database for this branch failed: ${forOutput(message)}\n` +
        'Fix the problem, then run `spindb branch sync`.\n',
    )
    return sync.code
  }
  const url = String(syncJson?.connectionString ?? '')
  const active = String(syncJson?.container ?? answers.name)

  const out: string[] = ['', `Git branching is on for ${context.repoRoot}.`]
  out.push(`  ${context.currentBranch} -> ${active} is live`)
  if (url) out.push(`  DATABASE_URL: ${forOutput(url)}`)

  if (answers.writeEnv && url) {
    const envPath = join(context.repoRoot, '.env')
    const action = writeEnvAssignment({
      filePath: envPath,
      key: 'DATABASE_URL',
      value: url,
    })
    out.push(`  .env: DATABASE_URL ${action}`)
    if (!isGitIgnored(context.repoRoot, '.env')) {
      out.push('  Warning: .env is not gitignored. Add it to .gitignore.')
    }
  }

  out.push('')
  out.push(
    'Commit .spindb/branch.json so teammates share the setup; they run `spindb branch hooks install` after cloning.',
  )
  out.push(
    'Check it anytime with `spindb branch status`; clean up gone branches with `spindb branch prune`.',
  )
  if (!spindbOnPath()) {
    out.push(
      'Warning: the git hook calls `spindb`, which is not on your PATH. Install it with `npm install -g spindb` so checkouts switch databases.',
    )
  }
  process.stdout.write(`${out.join('\n')}\n`)
  return 0
}

export async function runRepoInit(options: {
  args: string[]
}): Promise<number> {
  const [sub] = options.args
  if (sub !== 'init') {
    process.stderr.write(`${REPO_INIT_HELP}\n`)
    return 1
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(
      `layerbase repo init needs an interactive terminal.\n\n${REPO_INIT_HELP}\n`,
    )
    return 1
  }

  const repoRoot = git(process.cwd(), ['rev-parse', '--show-toplevel'])
  if (!repoRoot) {
    process.stderr.write(
      'Not a git repository. Run `layerbase repo init` inside your project (or `git init` first).\n',
    )
    return 1
  }
  const currentBranch = git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!currentBranch || currentBranch === 'HEAD') {
    process.stderr.write(
      'No branch is checked out (detached HEAD or no commits yet). Check out a branch, then run `layerbase repo init` again.\n',
    )
    return 1
  }

  process.stdout.write('Checking spindb and your databases...\n')
  const help = await captureSpindb(['branch', 'init', '--help'])
  if (help.code !== 0 || !help.stdout.includes('--mode')) {
    process.stderr.write(
      'This needs spindb 0.79.0 or newer. Update it with `npm install -g spindb@latest`, then run `layerbase repo init` again.\n',
    )
    return 1
  }

  const [containers, cloud] = await Promise.all([loadContainers(), loadCloud()])
  const branches = (
    git(repoRoot, ['branch', '--list', '--format=%(refname:short)']) ?? ''
  )
    .split('\n')
    .map((b) => b.trim())
    .filter(Boolean)

  const context: RepoContext = {
    repoRoot,
    currentBranch,
    branches,
    containers,
    cloud,
  }

  let result: CompleteAnswers | null = null
  const app = render(
    <Wizard
      context={context}
      onDone={(answers) => {
        result = answers
      }}
    />,
  )
  await app.waitUntilExit()

  if (!result) {
    process.stdout.write(
      `Cancelled. Nothing changed in ${basename(repoRoot)}.\n`,
    )
    return 0
  }
  return applySetup(context, result)
}
