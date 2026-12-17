import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  branchDiagram,
  buildBranchInitArgs,
  formatCommand,
  isValidContainerName,
  type CompleteAnswers,
} from '../src/lib/repo-init.ts'

const LOCAL: CompleteAnswers = {
  mode: 'local',
  source: { kind: 'existing' },
  name: 'myapp',
  stagingBranch: 'dev',
  productionBranch: 'main',
  onSwitch: 'stop',
}

describe('repo init: buildBranchInitArgs', () => {
  it('builds Local Mode args for an existing database', () => {
    assert.deepEqual(buildBranchInitArgs(LOCAL), [
      'branch',
      'init',
      'myapp',
      '--mode',
      'local',
      '--staging-branch',
      'dev',
      '--production-branch',
      'main',
      '--on-switch',
      'stop',
      '--json',
    ])
  })

  it('adds create flags and never passes Mirror-only flags in Local Mode', () => {
    const args = buildBranchInitArgs({
      ...LOCAL,
      productionBranch: undefined,
      forkFrom: 'main',
      resetStagingOnNewFeature: true,
      source: { kind: 'create', engine: 'postgresql', port: '5433' },
    })
    assert.ok(args.includes('--engine'))
    assert.ok(args.includes('5433'))
    assert.ok(!args.includes('--fork-from'))
    assert.ok(!args.includes('--reset-staging-on-new-feature'))
    assert.ok(!args.includes('--production-branch'))
  })

  it('builds Mirror Mode args with fork parent and reset', () => {
    const args = buildBranchInitArgs({
      ...LOCAL,
      mode: 'mirror',
      forkFrom: 'main',
      onSwitch: 'delete',
      resetStagingOnNewFeature: true,
      source: { kind: 'cloud', dbRef: 'db_1', label: 'prod' },
    })
    assert.deepEqual(args.slice(3, 5), ['--mode', 'mirror'])
    assert.ok(args.includes('--reset-staging-on-new-feature'))
    assert.equal(args[args.indexOf('--fork-from') + 1], 'main')
    assert.ok(!args.includes('--engine'), 'a cloud clone is already created')
  })
})

describe('repo init: formatCommand', () => {
  it('drops --json and quotes only when needed', () => {
    assert.equal(
      formatCommand([
        'branch',
        'init',
        'app',
        '--staging-branch',
        "it's",
        '--json',
      ]),
      `spindb branch init app --staging-branch 'it'\\''s'`,
    )
  })
})

describe('repo init: branchDiagram', () => {
  it('shows production and staging sharing the base in Local Mode', () => {
    const text = branchDiagram(LOCAL).join('\n')
    assert.match(text, /main\s+─┐/)
    assert.match(text, /dev\s+─┴─▶ myapp/)
    assert.match(text, /stopped/)
  })

  it('shows the staging DB and fork parent in Mirror Mode', () => {
    const text = branchDiagram({
      ...LOCAL,
      mode: 'mirror',
      forkFrom: 'main',
      onSwitch: 'delete',
    }).join('\n')
    assert.match(text, /dev\s+──▶ myapp__dev/)
    assert.match(text, /from myapp\)/)
    assert.match(text, /deleted/)
  })

  it('draws placeholders before anything is answered', () => {
    assert.match(branchDiagram({}).join('\n'), /<database>/)
  })
})

describe('repo init: isValidContainerName', () => {
  it('follows the spindb rule', () => {
    assert.ok(isValidContainerName('my_app-1'))
    assert.ok(!isValidContainerName('1app'))
    assert.ok(!isValidContainerName('my app'))
  })
})
