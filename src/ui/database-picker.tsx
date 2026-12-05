import { render, Box, Text } from 'ink'
import { Menu } from '@/ui/menu'
import type { MenuItem } from '@/ui/menu'
import { Connecting } from '@/ui/connecting'
import { runView } from '@/ui/run-view'
import { listDatabases } from '@/lib/cloud-api'
import type { CloudDatabase } from '@/lib/cloud-api'
import { branchHint } from '@/lib/database-list'
import { forOutput } from '@/lib/cli-output'

const BACK = '__back__'

async function pickDatabase(
  databases: CloudDatabase[],
): Promise<string | null> {
  const items: MenuItem[] = databases.map((db) => {
    // A branch and its parent can look identical here (same engine, same
    // status), so name the parent when the row is a branch.
    const branch = branchHint(db)
    return {
      label: db.name,
      value: db.id,
      hint: branch
        ? `${db.engine} · ${db.status} · ${branch}`
        : `${db.engine} · ${db.status}`,
    }
  })
  items.push({ label: 'Back', value: BACK })
  const chosen = await runView<string>((resolve) => (
    <Box flexDirection="column" paddingY={1}>
      <Text bold>Pick a database to connect to</Text>
      <Box marginTop={1}>
        <Menu items={items} onSelect={resolve} />
      </Box>
    </Box>
  ))
  // Ctrl+C (null) or Back both mean "cancel".
  return chosen === null || chosen === BACK ? null : chosen
}

// List the user's databases and let them pick one (used when connect, clone or
// a client alias such as psql is run without a db argument). `engines` limits
// the list to the ones the chosen client can drive. Returns null on error,
// empty or cancel.
export async function selectDatabase(
  options: { engines?: ReadonlySet<string> } = {},
): Promise<string | null> {
  const spinner = render(<Connecting label="Loading your databases..." />)
  let databases: CloudDatabase[]
  try {
    databases = await listDatabases()
  } catch (error) {
    spinner.unmount()
    process.stderr.write(`${forOutput((error as Error).message)}\n`)
    return null
  }
  spinner.unmount()
  const { engines } = options
  const matching = engines
    ? databases.filter((db) => engines.has(db.engine))
    : databases
  if (matching.length === 0) {
    process.stdout.write(
      databases.length === 0
        ? 'No databases yet. Create one at https://layerbase.com.\n'
        : 'None of your databases can be opened with this client.\n',
    )
    return null
  }
  return pickDatabase(matching)
}
