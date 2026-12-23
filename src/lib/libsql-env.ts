import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  activeEnvKeys,
  readEnvFile,
  writeEnvAssignment,
  type EnvWriteAction,
} from '@/lib/env-file'

// Where `migrate --write-env` puts a cloud libSQL database's two values. Not
// `.env`: local development would then read and write production data.
export const LIBSQL_ENV_FILE = '.env.production.local'

// Highest priority first. An app that already reads one of these keeps it, so
// moving from Turso needs no code change.
const URL_KEYS = [
  'TURSO_DATABASE_URL',
  'TURSO_CONNECTION_URL',
  'TURSO_URL',
  'LIBSQL_URL',
]
const TOKEN_KEYS = ['TURSO_AUTH_TOKEN', 'LIBSQL_AUTH_TOKEN']

// Read for variable names only, never for values.
const ENV_FILES = [
  LIBSQL_ENV_FILE,
  '.env.production',
  '.env.local',
  '.env',
  '.env.development.local',
  '.env.development',
  '.env.example',
]

export type LibsqlEnvNames = { urlKey: string; tokenKey: string }

// A local `file:` database needs no token, so an app often defines only the URL
// name. The missing half then follows the family of the one that was found.
export function pickLibsqlEnvNames(
  definedKeys: ReadonlySet<string>,
): LibsqlEnvNames {
  const urlKey = URL_KEYS.find((key) => definedKeys.has(key))
  const tokenKey = TOKEN_KEYS.find((key) => definedKeys.has(key))
  const isTurso = (urlKey ?? tokenKey)?.startsWith('TURSO_') ?? false
  return {
    urlKey: urlKey ?? (isTurso ? 'TURSO_DATABASE_URL' : 'LIBSQL_URL'),
    tokenKey: tokenKey ?? (isTurso ? 'TURSO_AUTH_TOKEN' : 'LIBSQL_AUTH_TOKEN'),
  }
}

function definedEnvKeys(directory: string): Set<string> {
  const keys = new Set<string>()
  for (const file of ENV_FILES) {
    let contents: string | null
    try {
      contents = readEnvFile(join(directory, file))
    } catch {
      // Unreadable: it only costs us a name hint.
      continue
    }
    for (const key of activeEnvKeys(contents ?? '')) keys.add(key)
  }
  return keys
}

export type LibsqlEnvWrite = LibsqlEnvNames & {
  path: string
  urlAction: EnvWriteAction
  tokenAction: EnvWriteAction
}

export function writeLibsqlEnv(options: {
  directory: string
  url: string
  token: string
}): LibsqlEnvWrite {
  const { directory, url, token } = options
  const names = pickLibsqlEnvNames(definedEnvKeys(directory))
  const filePath = join(directory, LIBSQL_ENV_FILE)
  // A link to .env would put production values into local development.
  const existing = lstatSync(filePath, { throwIfNoEntry: false })
  if (existing?.isSymbolicLink()) {
    throw new Error(`${LIBSQL_ENV_FILE} is a symbolic link`)
  }
  // A new file is created private. One that is already there may be readable by
  // every user of the machine, and it is about to hold a token.
  if (existing) chmodSync(filePath, 0o600)
  const urlAction = writeEnvAssignment({
    filePath,
    key: names.urlKey,
    value: url,
  })
  const tokenAction = writeEnvAssignment({
    filePath,
    key: names.tokenKey,
    value: token,
  })
  return { ...names, path: LIBSQL_ENV_FILE, urlAction, tokenAction }
}

// True only when git says the file would be committed. No git, or no
// repository, is not a warning.
export function isUnignoredByGit(filePath: string): boolean {
  const result = spawnSync('git', ['check-ignore', '-q', basename(filePath)], {
    cwd: dirname(filePath),
    stdio: 'ignore',
    timeout: 5000,
  })
  return result.status === 1
}
