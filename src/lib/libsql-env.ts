import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync } from 'node:fs'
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

// `files` holds the names each env file defines, highest priority first. The
// first file with any of them decides, so sample names in .env.example never
// beat the ones production reads. An app can keep the URL and the token in
// different files, or have no token yet (a local `file:` database), so a missing
// half comes from a later file of the same family, else from its usual name.
export function pickLibsqlEnvNames(
  files: ReadonlySet<string>[],
): LibsqlEnvNames {
  const find = (candidates: string[], from: ReadonlySet<string>[]) => {
    for (const keys of from) {
      const found = candidates.find((key) => keys.has(key))
      if (found) return found
    }
    return undefined
  }
  const first = files.find((keys) => find([...URL_KEYS, ...TOKEN_KEYS], [keys]))
  const own = first ? [first] : []
  const urlKey = find(URL_KEYS, own)
  const tokenKey = find(TOKEN_KEYS, own)
  const family = (urlKey ?? tokenKey)?.startsWith('TURSO_')
    ? 'TURSO_'
    : 'LIBSQL_'
  const inFamily = (key: string) => key.startsWith(family)
  return {
    urlKey:
      urlKey ??
      find(URL_KEYS.filter(inFamily), files) ??
      (family === 'TURSO_' ? 'TURSO_DATABASE_URL' : 'LIBSQL_URL'),
    tokenKey:
      tokenKey ??
      find(TOKEN_KEYS.filter(inFamily), files) ??
      `${family}AUTH_TOKEN`,
  }
}

function definedEnvKeys(directory: string): Set<string>[] {
  return ENV_FILES.map((file) => {
    try {
      return new Set(activeEnvKeys(readEnvFile(join(directory, file)) ?? ''))
    } catch {
      // Unreadable: it only costs us a name hint.
      return new Set<string>()
    }
  })
}

// Why the env file must not be written, or null. `migrate` also asks before it
// creates anything, so nobody waits for a copy to learn this.
export function libsqlEnvRefusal(directory: string): string | null {
  const filePath = join(directory, LIBSQL_ENV_FILE)
  // A link to .env would put production values into local development.
  if (lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return `${LIBSQL_ENV_FILE} is a symbolic link`
  }
  // .gitignore does not apply to a tracked file, so the next `git commit -a`
  // would publish the token.
  const tracked = isTrackedByGit(filePath)
  if (tracked) {
    return (
      `git tracks ${LIBSQL_ENV_FILE}, so a commit could publish the token. ` +
      `Run \`git rm --cached ${LIBSQL_ENV_FILE}\` and add it to .gitignore first`
    )
  }
  if (tracked === null) {
    return (
      `git could not say whether it tracks ${LIBSQL_ENV_FILE}, and a commit could publish the token. ` +
      'Run `git status` here to see what is wrong, or leave out --write-env'
    )
  }
  return null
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
  const refusal = libsqlEnvRefusal(directory)
  if (refusal) throw new Error(refusal)
  // A new file is created private. One that is already there may be readable by
  // every user of the machine, and it is about to hold a token.
  if (existsSync(filePath)) chmodSync(filePath, 0o600)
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

// Runs git in the file's folder. Null when git is missing or did not answer.
function gitStatus(args: string[], filePath: string): number | null {
  return spawnSync('git', [...args, basename(filePath)], {
    cwd: dirname(filePath),
    stdio: 'ignore',
    timeout: 5000,
  }).status
}

// Null when git could not say: it is missing, timed out or refused the
// repository. The same exit code outside any repository means untracked.
function isTrackedByGit(filePath: string): boolean | null {
  const status = gitStatus(['ls-files', '--error-unmatch', '--'], filePath)
  if (status === 0) return true
  if (status === 1) return false
  return isInsideRepository(dirname(filePath)) ? null : false
}

function isInsideRepository(directory: string): boolean {
  if (existsSync(join(directory, '.git'))) return true
  const parent = dirname(directory)
  return parent !== directory && isInsideRepository(parent)
}

// True only when git says the file would be committed. No git, or no
// repository, is not a warning.
export function isUnignoredByGit(filePath: string): boolean {
  return gitStatus(['check-ignore', '-q'], filePath) === 1
}
