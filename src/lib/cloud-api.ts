import { loadCredentials, loadStoredApiKey } from '@/lib/config'
import { getVersion } from '@/lib/version'

// Sent on every cloud API request so CLI traffic is attributable in server logs
// (vs the desktop app or the dashboard). Read from package.json, not hardcoded.
const USER_AGENT = `layerbase-cli/${getVersion()}`

// Interactive (browser-JWT) mode talks to the web app, which proxies to cloud.
// These /api/cli/* endpoints and the /auth/cli login pages live in the web app
// (app/(frontend)/api/cli/* and app/(frontend)/auth/cli/*).
export const DEFAULT_API_URL =
  process.env.LAYERBASE_API_URL ?? 'https://layerbase.com'

// Headless (sk_ key) mode talks DIRECTLY to the cloud /v1 API for most calls,
// the base the public /docs/api uses. Two exceptions go through the web app:
// creates (POST /api/cli/databases, for placement and the account checks) and
// a per-database call the API host answers 404 for (the database runs
// elsewhere; see fetchDatabaseViaWebApp).
const DEFAULT_CLOUD_API_URL = 'https://cloud.layerbase.dev'

export function cloudApiBaseUrl(): string {
  return process.env.LAYERBASE_CLOUD_API_URL ?? DEFAULT_CLOUD_API_URL
}

// Set once from the CLI flags (before any cloud call) so `--api-key` wins over
// the env var and the stored key, and `--api-url` wins over the stored host.
// Kept as module state to avoid threading an auth argument through every
// command; the CLI is a single-shot process.
let apiKeyFlag: string | undefined
let apiUrlFlag: string | undefined

export function configureCloudAuth(options: {
  apiKey?: string
  apiUrl?: string
}): void {
  apiKeyFlag = options.apiKey
  apiUrlFlag = options.apiUrl
}

// Precedence for the WEB app base (dashboard links, the /auth/cli pages):
// --api-url flag > the host the user actually logged into > LAYERBASE_API_URL /
// the default. Pure so the precedence is unit-testable. NOT the same thing as
// cloudApiBaseUrl(): cloud.layerbase.dev serves the /v1 API, not the dashboard.
export function pickWebAppBaseUrl(sources: {
  flag?: string
  stored?: string | null
  fallback?: string
}): string {
  return sources.flag || sources.stored || sources.fallback || DEFAULT_API_URL
}

// The web app base for user-facing links, resolved the same way every request
// resolves its host instead of hardcoding the default.
export async function webAppBaseUrl(): Promise<string> {
  const credentials = await loadCredentials()
  return pickWebAppBaseUrl({
    flag: apiUrlFlag,
    stored: credentials?.apiUrl,
    fallback: DEFAULT_API_URL,
  })
}

// Precedence: --api-key flag > LAYERBASE_API_KEY env > stored key file. Pure so
// the precedence is unit-testable without touching the filesystem or env.
export function pickApiKey(sources: {
  flag?: string
  env?: string
  stored?: string | null
}): string | undefined {
  return sources.flag || sources.env || sources.stored || undefined
}

export async function resolveApiKey(): Promise<string | undefined> {
  return pickApiKey({
    flag: apiKeyFlag,
    env: process.env.LAYERBASE_API_KEY,
    stored: await loadStoredApiKey(),
  })
}

type ResolvedAuth =
  | { mode: 'key'; apiKey: string; baseUrl: string }
  | { mode: 'jwt'; token: string; apiUrl: string }

export async function resolveAuth(): Promise<ResolvedAuth> {
  const key = await resolveApiKey()
  if (key) {
    return { mode: 'key', apiKey: key, baseUrl: cloudApiBaseUrl() }
  }

  const credentials = await loadCredentials()
  if (!credentials?.token) {
    throw new CloudApiError({
      status: 0,
      message:
        'Not authenticated. Set LAYERBASE_API_KEY (or pass --api-key) for ' +
        'headless use, or run `layerbase login`.',
    })
  }
  return { mode: 'jwt', token: credentials.token, apiUrl: credentials.apiUrl }
}

export type CloudErrorInfo = {
  status: number
  code?: string
  message: string
  body?: Record<string, unknown>
}

export class CloudApiError extends Error {
  info: CloudErrorInfo
  constructor(info: CloudErrorInfo) {
    super(info.message)
    this.name = 'CloudApiError'
    this.info = info
  }
}

// A distinct, script-friendly exit code per failure class. 0 is success; 1 is a
// generic/usage error. Agents can branch on these without parsing text.
export function exitCodeForStatus(status: number): number {
  switch (status) {
    case 401:
      return 3 // auth: invalid/revoked/expired credentials
    case 402:
      return 4 // billing: suspended account
    case 409:
      return 5 // capacity: pool exhausted, try later
    case 429:
      return 6 // quota / rate limit
    default:
      return 1
  }
}

// 7: a create was refused because the target is under memory or storage
// pressure and the capacity risk was not accepted (no --accept-capacity-risk in
// a non-interactive run, or Cancel at the prompt). Distinct from 5 on purpose:
// 5 means "try later", 7 means "re-run with --accept-capacity-risk to proceed".
export const EXIT_CAPACITY_RISK = 7

export const CAPACITY_RISK_CODE = 'capacity_risk_unacknowledged'

// 8: a create was refused because it needs a server choice the cloud could
// not make: no explicit or default server applies, the chosen server is not
// accepting new databases, or the --server value matches no server. Distinct
// from 5 on purpose: 5 means "try later", 8 means "re-run with --server".
export const EXIT_SERVER_CHOICE = 8

export const SERVER_CHOICE_CODES: ReadonlySet<string> = new Set([
  'server_choice_required',
  'server_not_accepting',
  'server_not_found',
])

// The chosen server is temporarily unreachable: retryable, so it shares 5.
export const SERVER_UNAVAILABLE_CODE = 'server_unavailable'

// Status-based mapping plus the typed codes that need their own exit code.
export function exitCodeForCloudError(info: {
  status: number
  code?: string
}): number {
  if (info.code === CAPACITY_RISK_CODE) return EXIT_CAPACITY_RISK
  if (info.code && SERVER_CHOICE_CODES.has(info.code)) {
    return EXIT_SERVER_CHOICE
  }
  if (info.code === SERVER_UNAVAILABLE_CODE) return exitCodeForStatus(409)
  return exitCodeForStatus(info.status)
}

// One server a create can target, as listed on a server-choice refusal.
// `server` is the value to pass to --server.
export type ServerOption = {
  server: string
  name: string
  kind: 'shared' | 'dedicated'
  accepting: boolean
  reason?: string
}

export type ServerChoice = {
  serverOptions: ServerOption[]
  settingsUrl?: string
}

export function isServerRefusalCode(code: string | undefined): boolean {
  return Boolean(
    code && (SERVER_CHOICE_CODES.has(code) || code === SERVER_UNAVAILABLE_CODE),
  )
}

// Defensive parse: entries without a usable `server` value are dropped, so a
// malformed body still prints the server's own message and whatever is valid.
export function parseServerChoice(body: unknown): ServerChoice {
  const raw =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const options: ServerOption[] = []
  if (Array.isArray(raw.serverOptions)) {
    for (const entry of raw.serverOptions) {
      if (!entry || typeof entry !== 'object') continue
      const option = entry as Record<string, unknown>
      if (typeof option.server !== 'string' || !option.server) continue
      options.push({
        server: option.server,
        name: typeof option.name === 'string' ? option.name : option.server,
        kind: option.kind === 'dedicated' ? 'dedicated' : 'shared',
        accepting: option.accepting !== false,
        reason: typeof option.reason === 'string' ? option.reason : undefined,
      })
    }
  }
  return {
    serverOptions: options,
    settingsUrl:
      typeof raw.settingsUrl === 'string' ? raw.settingsUrl : undefined,
  }
}

// What GET /api/cli/server-options answers: the servers a create may choose,
// plus `defaultServer`, what a create with no --server gets (null when the
// team has to choose).
export type ServerOptions = ServerChoice & { defaultServer: string | null }

export const NO_SERVER_OPTIONS: ServerOptions = {
  serverOptions: [],
  defaultServer: null,
}

export function parseServerOptions(body: unknown): ServerOptions {
  const raw =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  return {
    ...parseServerChoice(body),
    defaultServer:
      typeof raw.defaultServer === 'string' ? raw.defaultServer : null,
  }
}

// The human follow-up printed under a server refusal's message: one line per
// option, then how to choose and where the team default is set.
export function describeServerChoice(choice: ServerChoice): string[] {
  const lines: string[] = []
  if (choice.serverOptions.length > 0) {
    lines.push('Servers:')
    for (const option of choice.serverOptions) {
      const status = option.accepting
        ? ''
        : ` (not accepting${option.reason ? `: ${option.reason}` : ''})`
      lines.push(`  ${option.server}  ${option.name}${status}`)
    }
    lines.push('Pass --server <value> to choose one.')
  }
  if (choice.settingsUrl) {
    lines.push(`Set the team default server at ${choice.settingsUrl}`)
  }
  return lines
}

// The pressure object the cloud attaches to a capacity refusal (and returns
// from GET /v1/placement/pressure). Percentages are null when the cloud could
// not sample that resource.
export type CapacityPressure = {
  pressured: boolean
  reasons: string[]
  memoryPercent: number | null
  storagePercent: number | null
  scope?: string
  thresholds?: { memoryPercent?: number; storagePercent?: number }
}

function percentOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Defensive parse: anything missing becomes empty/null rather than throwing, so
// a malformed body still produces a readable warning.
export function parseCapacityPressure(value: unknown): CapacityPressure {
  const raw =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const thresholdsRaw =
    raw.thresholds && typeof raw.thresholds === 'object'
      ? (raw.thresholds as Record<string, unknown>)
      : undefined
  return {
    pressured: raw.pressured === true,
    reasons: Array.isArray(raw.reasons)
      ? raw.reasons.filter((r): r is string => typeof r === 'string')
      : [],
    memoryPercent: percentOrNull(raw.memoryPercent),
    storagePercent: percentOrNull(raw.storagePercent),
    scope: typeof raw.scope === 'string' ? raw.scope : undefined,
    thresholds: thresholdsRaw
      ? {
          memoryPercent:
            percentOrNull(thresholdsRaw.memoryPercent) ?? undefined,
          storagePercent:
            percentOrNull(thresholdsRaw.storagePercent) ?? undefined,
        }
      : undefined,
  }
}

function formatPercent(value: number): string {
  return `${Math.round(value * 10) / 10}%`
}

// One line per pressured resource, built only from what the response carries:
// "memory at 84% (threshold 75%)". Never a hardcoded threshold.
export function describeCapacityPressure(pressure: CapacityPressure): string[] {
  const lines: string[] = []
  const resources: Array<{
    reason: string
    label: string
    percent: number | null
    threshold?: number
  }> = [
    {
      reason: 'memory',
      label: 'Memory',
      percent: pressure.memoryPercent,
      threshold: pressure.thresholds?.memoryPercent,
    },
    {
      reason: 'storage',
      label: 'Storage',
      percent: pressure.storagePercent,
      threshold: pressure.thresholds?.storagePercent,
    },
  ]
  for (const resource of resources) {
    if (!pressure.reasons.includes(resource.reason)) continue
    const used =
      resource.percent == null
        ? 'under pressure'
        : `at ${formatPercent(resource.percent)} used`
    const threshold =
      resource.threshold == null
        ? ''
        : ` (warning threshold ${formatPercent(resource.threshold)})`
    lines.push(`${resource.label} ${used}${threshold}`)
  }
  for (const reason of pressure.reasons) {
    if (reason !== 'memory' && reason !== 'storage') {
      lines.push(`${reason} under pressure`)
    }
  }
  if (lines.length === 0) lines.push('Resources under pressure')
  const scope =
    pressure.scope === 'host'
      ? 'the server'
      : pressure.scope === 'account'
        ? 'your account container'
        : undefined
  return scope ? lines.map((line) => `${line} on ${scope}`) : lines
}

export function isCapacityRiskError(error: unknown): error is CloudApiError {
  return (
    error instanceof CloudApiError && error.info.code === CAPACITY_RISK_CODE
  )
}

function mapErrorMessage(
  status: number,
  code: string | undefined,
  serverMessage: string,
  body: Record<string, unknown>,
  mode: 'key' | 'jwt',
): string {
  // Typed codes carry the clearest intent regardless of their HTTP status.
  // The server's own text for a server refusal already names the options.
  if (isServerRefusalCode(code) && serverMessage) {
    return serverMessage
  }
  if (code === 'invalid_ttl') {
    return (
      serverMessage || '--ttl must be a whole number of hours between 1 and 72.'
    )
  }
  if (code === 'branch_on_transient_forbidden') {
    return (
      'Transient (--ttl) databases cannot be branched. Create a non-TTL ' +
      'parent database for branch-per-PR workflows.'
    )
  }
  if (status === 401) {
    return mode === 'key'
      ? 'Invalid or revoked API key. Create a new one at ' +
          'https://layerbase.com/cloud/settings.'
      : 'Your session has expired. Run `layerbase login` to sign in again.'
  }
  if (status === 402) {
    return (
      serverMessage ||
      'Your account is paused. Add credits or contact support to resume.'
    )
  }
  if (status === 429 && code === 'programmatic_create_limit_reached') {
    const used = body.used ?? '?'
    const limit = body.limit ?? '?'
    const resets =
      typeof body.resetsAt === 'string' ? ` Resets ${body.resetsAt}.` : ''
    return (
      `Monthly programmatic create limit reached (${used}/${limit}).${resets} ` +
      'Upgrade for a higher limit at https://layerbase.com/pricing.'
    )
  }
  if (code === 'pooler_sync_cooldown' || code === 'pooler_sync_busy') {
    const wait =
      typeof body.retryAfterSeconds === 'number' && body.retryAfterSeconds > 0
        ? ` Try again in ${Math.ceil(body.retryAfterSeconds)} seconds.`
        : ' Wait a moment and try again.'
    return `${serverMessage || 'A pooler user sync is already running.'}${wait}`
  }
  if (status === 429) {
    return serverMessage || 'Rate limited. Wait a moment and try again.'
  }
  if (code === CAPACITY_RISK_CODE) {
    const lines = describeCapacityPressure(parseCapacityPressure(body.pressure))
    return (
      `Capacity warning: ${lines.join('; ')}. No database was created. ` +
      'Re-run with --accept-capacity-risk to create it anyway.'
    )
  }
  if (status === 409) {
    return (
      serverMessage ||
      'Cloud capacity is temporarily unavailable. Try again shortly.'
    )
  }
  return `Cloud API ${status}: ${serverMessage}`
}

async function toCloudError(
  response: Response,
  mode: 'key' | 'jwt',
): Promise<CloudApiError> {
  let body: Record<string, unknown> = {}
  const text = await response.text().catch(() => '')
  if (text) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') {
        body = parsed as Record<string, unknown>
      }
    } catch {
      body = { error: text }
    }
  }
  const code = typeof body.code === 'string' ? body.code : undefined
  const serverMessage =
    typeof body.error === 'string' ? body.error : response.statusText
  return new CloudApiError({
    status: response.status,
    code,
    body,
    message: mapErrorMessage(response.status, code, serverMessage, body, mode),
  })
}

async function rawFetch(
  url: URL,
  token: string,
  mode: 'key' | 'jwt',
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      ...init?.headers,
    },
  })
  if (!response.ok) {
    throw await toCloudError(response, mode)
  }
  return response
}

// For cloud /v1-only endpoints (all mutations + /v1/me): requires a key. Fails
// with a clear, actionable message when only a browser JWT is available, since
// the web proxy does not expose these.
async function keyFetch(path: string, init?: RequestInit): Promise<Response> {
  const auth = await resolveAuth()
  if (auth.mode !== 'key') {
    throw new CloudApiError({
      status: 0,
      message:
        'This command needs a Layerbase API key. Set LAYERBASE_API_KEY or ' +
        'pass --api-key (create one at https://layerbase.com/cloud/settings).',
    })
  }
  try {
    return await rawFetch(new URL(path, auth.baseUrl), auth.apiKey, 'key', init)
  } catch (error) {
    if (!isDatabaseNotHereError(error, path)) throw error
    return await fetchDatabaseViaWebApp(path, auth.apiKey, init, error)
  }
}

// For the migration calls, where the source can refuse its own credentials too.
// A rejected Layerbase key always has a code; without one, the 401 is about the
// source (a wrong Turso token), and the server's text says so.
async function migrationFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await keyFetch(path, init)
  } catch (error) {
    if (
      error instanceof CloudApiError &&
      error.info.status === 401 &&
      !error.info.code &&
      typeof error.info.body?.error === 'string'
    ) {
      error.info.message = error.message = error.info.body.error
    }
    throw error
  }
}

// Per-database /v1 paths: `/v1/databases/<uuid>` and everything under it.
const DATABASE_PATH =
  /^\/v1\/databases\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[/?]|$)/i

// The API host answers for the databases it holds. A database placed elsewhere
// answers 404 there, so a per-database 404 is retried through the web app,
// which sends the identical request, with the same key, to wherever the
// database lives. Pure so the decision is unit-testable.
export function isDatabaseNotHereError(
  error: unknown,
  path: string,
): error is CloudApiError {
  return (
    error instanceof CloudApiError &&
    error.info.status === 404 &&
    DATABASE_PATH.test(path)
  )
}

export function webAppDatabaseRouteUrl(path: string, webBase: string): URL {
  return new URL(`/api/cli${path}`, webBase)
}

async function fetchDatabaseViaWebApp(
  path: string,
  apiKey: string,
  init: RequestInit | undefined,
  original: CloudApiError,
): Promise<Response> {
  try {
    return await rawFetch(
      webAppDatabaseRouteUrl(path, await webAppBaseUrl()),
      apiKey,
      'key',
      init,
    )
  } catch (error) {
    // A web app without the route answers 404/405 too: keep the original
    // answer, which names the database the user asked for.
    if (
      error instanceof CloudApiError &&
      (error.info.status === 404 || error.info.status === 405)
    ) {
      throw original
    }
    throw error
  }
}

export type CloudDatabase = {
  id: string
  name: string
  engine: string
  status: string
  region?: string
  version?: string
  // Transient-database TTL: `transient` flags a TTL database, `expiresAt` is its
  // ISO auto-delete time (null for a normal database). expires_at is read as a
  // defensive fallback in case an older cloud API uses the snake_case spelling.
  transient?: boolean
  expiresAt?: string | null
  expires_at?: string | null
  // Branch identity. The cloud list returns primaries and branches in ONE flat
  // array, so without these a branch reads as another database the account is
  // billed for - it is not, branches have their own per-plan limits. parentId
  // is the parent database's id, parentName its display name; both absent or
  // null on a primary. Optional so the CLI keeps working against a cloud build
  // that predates them: parentName shipped after parentId, so a branch may
  // carry the id alone.
  parentId?: string | null
  parentName?: string | null
  branchedAt?: string | null
  // Placement of the box serving this database. Present on GET /v1/databases.
  // The browser-token fan-out only includes serverPool once that route sends
  // it. Anything else is ignored by the TUI.
  server?: string | null
  serverPool?: string | null
  // 'member' on a database of a team someone else owns.
  access?: string | null
  // Rich fields from GET /v1/databases. The browser-token fan-out may omit
  // them. Connection strings stay off the TUI even when the payload has them.
  created_at?: string | null
  hostname?: string | null
  host?: string | null
  port?: number | null
  storageClass?: string | null
  memoryLimitMb?: number | null
  environment?: string | null
  lastActivityAt?: string | null
  locked?: number | boolean | null
}

export type ConnectionInfo = {
  engine: string
  // Engine version (e.g. '17', '8.0'), used to create a matching local
  // container when cloning. Optional: present once the cloud connection-info
  // endpoint exposes it.
  version?: string
  host: string
  port: number
  database: string
  username: string
  password: string
  // Some engines hand back a ready-made URI instead of discrete parts.
  uri?: string
  tls?: boolean
}

export type WhoamiResponse = {
  user: {
    id: string
    email: string
    name: string | null
    avatarUrl: string | null
    role: 'admin' | 'user' | null
  }
  hasActivePlan: boolean
  cloudApiKey: string | null
}

// GET /v1/me (added in a parallel cloud PR). programmaticCreates reports the
// monthly api-key-authenticated create usage so agents can report standing.
export type MeResponse = {
  user: { id: string; email: string; plan?: string | null }
  usage?: {
    programmaticCreates?: {
      used: number
      // null when the plan is unmetered (Dedicated/Custom on own hardware).
      limit: number | null
      // ISO, the first instant of next UTC month.
      resetsAt: string
    }
  }
}

// The subset of GET /v1/databases/:id we map into ConnectionInfo for key mode.
type V1Database = {
  engine: string
  version?: string
  host: string
  port: number
  database: string
  username: string
  password: string
  connectionString?: string
}

// Browser-JWT identity enrichment, called right after an interactive login to
// backfill the cached cloud API key. JWT-only by design (the shape differs from
// the headless /v1/me below); key-mode callers use getMe() instead.
export async function whoami(): Promise<WhoamiResponse> {
  const credentials = await loadCredentials()
  if (!credentials?.token) {
    throw new CloudApiError({
      status: 0,
      message: 'Not logged in. Run `layerbase login` first.',
    })
  }
  const response = await rawFetch(
    new URL('/api/cli/whoami', credentials.apiUrl),
    credentials.token,
    'jwt',
  )
  return (await response.json()) as WhoamiResponse
}

// Headless identity + usage. Returns null when /v1/me is not deployed yet (404)
// so the caller can fall back to a database-list probe.
export async function getMe(): Promise<MeResponse | null> {
  try {
    const response = await keyFetch('/v1/me')
    return (await response.json()) as MeResponse
  } catch (error) {
    if (error instanceof CloudApiError && error.info.status === 404) {
      return null
    }
    throw error
  }
}

async function fetchDatabaseList(
  url: URL,
  token: string,
  mode: 'key' | 'jwt',
): Promise<CloudDatabase[]> {
  const response = await rawFetch(url, token, mode)
  const data = (await response.json()) as { databases?: CloudDatabase[] }
  return data.databases ?? []
}

// The key list is one box (the shared host). The browser-token list is the web
// app's fan-out across every shared box plus the caller's dedicated boxes.
// Overlay the key rows onto the fan-out so shared databases keep the richer
// fields, and dedicated rows still appear. A key row the fan-out missed is
// appended, so a partial fan-out cannot hide a database the key already saw.
export function mergeDatabaseLists(
  fanout: CloudDatabase[],
  detailed: CloudDatabase[],
): CloudDatabase[] {
  const detailById = new Map(detailed.map((row) => [row.id, row]))
  const seen = new Set<string>()
  const merged = fanout.map((row) => {
    seen.add(row.id)
    const detail = detailById.get(row.id)
    return detail ? { ...row, ...detail } : row
  })
  for (const row of detailed) {
    if (!seen.has(row.id)) merged.push(row)
  }
  return merged
}

export async function listDatabases(): Promise<CloudDatabase[]> {
  const auth = await resolveAuth()
  if (auth.mode === 'jwt') {
    return fetchDatabaseList(
      new URL('/api/cli/databases', auth.apiUrl),
      auth.token,
      'jwt',
    )
  }

  const shared = await fetchDatabaseList(
    new URL('/v1/databases', auth.baseUrl),
    auth.apiKey,
    'key',
  )
  // The direct list covers only the box the API host reaches. The web app's
  // fan-out covers every box: a stored browser login reaches it, and so does
  // the key itself on a current web app (an older one refuses the key). A
  // fan-out failure leaves the direct list in place.
  const credentials = await loadCredentials()
  try {
    const fanout = credentials?.token
      ? await fetchDatabaseList(
          new URL('/api/cli/databases', credentials.apiUrl),
          credentials.token,
          'jwt',
        )
      : await fetchDatabaseList(
          new URL('/api/cli/databases', await webAppBaseUrl()),
          auth.apiKey,
          'key',
        )
    return mergeDatabaseLists(fanout, shared)
  } catch {
    return shared
  }
}

// Resolve a name-or-id to a concrete database id (the /v1 mutation endpoints are
// id-addressable). An exact id match wins over a name match.
export async function resolveDatabaseId(ref: string): Promise<string> {
  const databases = await listDatabases()
  const byId = databases.find((db) => db.id === ref)
  if (byId) return byId.id
  const byName = databases.find((db) => db.name === ref)
  if (byName) return byName.id
  throw new CloudApiError({
    status: 404,
    message:
      `No cloud database matches "${ref}". ` +
      'Run `layerbase cloud ls` to see yours.',
  })
}

export async function getConnectionInfo(
  dbRef: string,
): Promise<ConnectionInfo> {
  const auth = await resolveAuth()
  // The web route looks the id up on whichever box owns it, including a
  // dedicated box. A stored browser token can do that even when an API key is
  // also present. The ref is resolved to an id first: the route rejects names.
  const credentials = await loadCredentials()
  if (credentials?.token) {
    try {
      const id = await resolveDatabaseId(dbRef)
      const response = await rawFetch(
        new URL(
          `/api/cli/databases/${encodeURIComponent(id)}/connection-info`,
          credentials.apiUrl,
        ),
        credentials.token,
        'jwt',
      )
      return (await response.json()) as ConnectionInfo
    } catch (error) {
      // Key mode still has the shared-host /v1 path. A stale browser login
      // must not hide it. JWT mode has nothing else to try.
      if (auth.mode === 'jwt') throw error
    }
  }
  if (auth.mode === 'jwt') {
    throw new CloudApiError({
      status: 0,
      message: 'Not logged in. Run `layerbase login` first.',
    })
  }

  // Key mode: resolve to an id, read the full database, map its credentials.
  const id = await resolveDatabaseId(dbRef)
  const response = await keyFetch(`/v1/databases/${encodeURIComponent(id)}`)
  const db = (await response.json()) as V1Database
  return {
    engine: db.engine,
    version: db.version,
    host: db.host,
    port: db.port,
    database: db.database,
    username: db.username,
    password: db.password,
    uri: db.connectionString,
  }
}

export type CreateDatabaseResult = {
  id: string
  name: string
  engine: string
  version?: string
  status: string
  connectionString?: string
  directConnectionString?: string | null
  transient?: boolean
  expiresAt?: string | null
  expires_at?: string | null
}

// Optional create provenance: which surface created the database (`via`) and,
// for promote, WHAT KIND of local source it came from (`kind`). Metrics only -
// the cloud stores it as created_via/created_source_kind and never reads it
// back for a lifecycle, quota, or billing decision. Fire and forget: a cloud
// build that predates the field ignores the extra key, and a create must never
// fail over provenance, so nothing here throws.
export type CreateSource = {
  via: string
  kind?: string
}

// Mirror of the cloud-side sanitizer (layerbase-cloud
// src/api/databases/create.ts): a lowercase slug, at most 32 characters, no
// separators. This is a HARD PII rule rather than tidiness - a filesystem path,
// a filename, or a local container name must never leave the machine, and a
// bare slug is structurally incapable of carrying one.
const SOURCE_TOKEN_PATTERN = /^[a-z0-9_-]{1,32}$/

// Pure so the exact wire shape is unit-testable without a network call. An
// unusable `via` drops the whole block (a kind with no via is orphan metadata
// the cloud would discard anyway); an unusable `kind` drops just the kind.
export function buildCreateDatabaseBody(options: {
  name: string
  engine: string
  version?: string
  ttlHours?: number
  region?: string
  server?: string
  source?: CreateSource
  acknowledgeCapacityRisk?: boolean
}): Record<string, unknown> {
  // capacityWarningSupported: every CLI create can show the capacity warning,
  // so the cloud may refuse a pressured create with a 409 the CLI handles
  // (an older cloud ignores the key). acknowledgeCapacityRisk is sent only on
  // the resend after the user accepted that warning.
  const body: Record<string, unknown> = {
    engine: options.engine,
    name: options.name,
    capacityWarningSupported: true,
  }
  if (options.acknowledgeCapacityRisk === true) {
    body.acknowledgeCapacityRisk = true
  }
  // Omitted entirely when unknown, which is what makes the cloud pick its own
  // default version. Never send an empty string: that fails validation.
  if (options.version) {
    body.version = options.version
  }
  if (options.ttlHours != null) {
    body.ttlHours = options.ttlHours
  }
  // Omitted when not asked for: the server then uses its default region. The
  // CLI never checks the value; the server owns the region list and refuses
  // an unknown or plan-restricted region with a message to show as-is.
  if (options.region) {
    body.region = options.region
  }
  // Omitted when not asked for: the server then uses the team's default
  // server, or its automatic default. The server resolves and checks the value
  // ('shared', a dedicated server id or name, or 'dedicated').
  if (options.server) {
    body.server = options.server
  }
  const via = options.source?.via
  if (typeof via === 'string' && SOURCE_TOKEN_PATTERN.test(via)) {
    const kind = options.source?.kind
    body.source =
      typeof kind === 'string' && SOURCE_TOKEN_PATTERN.test(kind)
        ? { via, kind }
        : { via }
  }
  return body
}

// The web app's create (POST /api/cli/databases) runs the same placement and
// account checks as a dashboard create, so a CLI database lands where the
// dashboard would put it and --region is honored. A web app that predates the
// route answers 404 or 405; a key then falls back to the direct /v1 create,
// which still works but cannot place the database or take a region.
export function isCreateRouteMissing(error: unknown): boolean {
  return (
    error instanceof CloudApiError &&
    (error.info.status === 404 || error.info.status === 405) &&
    !error.info.code
  )
}

export const PROVISIONING_SLOW_CODE = 'provisioning_slow'

async function postCreate(
  body: Record<string, unknown>,
  url: URL,
  token: string,
  mode: 'key' | 'jwt',
): Promise<CreateDatabaseResult> {
  const response = await rawFetch(url, token, mode, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (response.status === 202) {
    // Accepted but still provisioning past the web app's wait. Not a failure,
    // but there is no database id to hand back yet.
    throw new CloudApiError({
      status: 202,
      code: PROVISIONING_SLOW_CODE,
      message:
        'The database is still being created. Run `layerbase cloud ls` in a ' +
        'minute to find it; do not create it again.',
    })
  }
  return (await response.json()) as CreateDatabaseResult
}

export async function createDatabase(options: {
  name: string
  engine: string
  version?: string
  ttlHours?: number
  region?: string
  server?: string
  source?: CreateSource
  acknowledgeCapacityRisk?: boolean
}): Promise<CreateDatabaseResult> {
  const body = buildCreateDatabaseBody(options)
  const auth = await resolveAuth()
  const webUrl = new URL('/api/cli/databases', await webAppBaseUrl())
  const token = auth.mode === 'key' ? auth.apiKey : auth.token
  try {
    return await postCreate(body, webUrl, token, auth.mode)
  } catch (error) {
    if (!isCreateRouteMissing(error)) throw error
    if (options.region) {
      throw new CloudApiError({
        status: 0,
        message:
          '--region is not supported by this Layerbase server yet. Omit ' +
          '--region, or try again later.',
      })
    }
    if (auth.mode !== 'key') {
      throw new CloudApiError({
        status: 0,
        message:
          'This command needs a Layerbase API key. Set LAYERBASE_API_KEY or ' +
          'pass --api-key (create one at https://layerbase.com/cloud/settings).',
      })
    }
    return postCreate(
      body,
      new URL('/v1/databases', auth.baseUrl),
      auth.apiKey,
      'key',
    )
  }
}

// The server choice for an interactive create. Never throws: a server that
// predates the endpoint (404), a failed request or no credentials all mean no
// choice, and the create then sends no server (the team's default applies).
export async function listServerOptions(): Promise<ServerOptions> {
  try {
    const auth = await resolveAuth()
    const token = auth.mode === 'key' ? auth.apiKey : auth.token
    const response = await rawFetch(
      new URL('/api/cli/server-options', await webAppBaseUrl()),
      token,
      auth.mode,
    )
    return parseServerOptions(await response.json())
  } catch {
    return NO_SERVER_OPTIONS
  }
}

// The SpinDB version running beside a database, or null when it cannot be read.
export async function getSpindbVersion(id: string): Promise<string | null> {
  try {
    const response = await keyFetch(
      `/v1/databases/${encodeURIComponent(id)}/container-status`,
    )
    const body = (await response.json()) as { containerSpindbVersion?: unknown }
    return typeof body.containerSpindbVersion === 'string'
      ? body.containerSpindbVersion
      : null
  } catch {
    return null
  }
}

// One entry of the cloud engine catalog (GET /v1/engines). Only the fields the
// CLI reads are typed; the endpoint returns the full engine registry.
export type CloudEngineInfo = {
  id: string
  name: string
  status: string
  hostedServiceAllowed: boolean
  defaultVersion?: string
  supportedVersions?: string[]
}

// GET /v1/engines - the cloud's public engine registry (no auth, by design:
// the web app's own codegen reads it). Always the cloud host, never the web
// app base: cloud.layerbase.dev serves /v1, layerbase.com does not.
export async function listEngines(): Promise<CloudEngineInfo[]> {
  const response = await fetch(new URL('/v1/engines', cloudApiBaseUrl()), {
    headers: { 'user-agent': USER_AGENT },
  })
  if (!response.ok) {
    throw new CloudApiError({
      status: response.status,
      message: `Could not read the cloud engine catalog (HTTP ${response.status}).`,
    })
  }
  const data: unknown = await response.json()
  return Array.isArray(data) ? (data as CloudEngineInfo[]) : []
}

export async function destroyDatabase(id: string): Promise<void> {
  await keyFetch(`/v1/databases/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function startDatabase(
  id: string,
): Promise<Record<string, unknown>> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(id)}/start`,
    { method: 'POST' },
  )
  return (await response.json()) as Record<string, unknown>
}

export async function stopDatabase(
  id: string,
): Promise<Record<string, unknown>> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(id)}/stop`,
    { method: 'POST' },
  )
  return (await response.json()) as Record<string, unknown>
}

// Wake returns as soon as the cloud accepts it (`?mode=async`). A synchronous
// wake can run for minutes, which would freeze the TUI. Poll the list for the
// running status. Hibernate stays synchronous: the caller is asking to sleep it.
export async function wakeDatabase(
  id: string,
): Promise<Record<string, unknown>> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(id)}/wake?mode=async`,
    { method: 'POST' },
  )
  return (await response.json()) as Record<string, unknown>
}

export async function hibernateDatabase(
  id: string,
): Promise<Record<string, unknown>> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(id)}/hibernate`,
    { method: 'POST' },
  )
  return (await response.json()) as Record<string, unknown>
}

export type BranchInfo = {
  id: string
  name: string
  engine: string
  status: string
  connectionString?: string
  branchedAt?: string | null
  branchMethod?: string | null
}

// Create (or, per ifExists, reuse/reset) a branch by name off a parent database.
// ifExists defaults to 'reuse' so `branch <db> <name>` is idempotent: rerunning
// it in CI returns the existing branch instead of erroring or auto-suffixing.
export async function createBranch(options: {
  parentId: string
  name: string
  ifExists?: 'reuse' | 'reset' | 'error'
}): Promise<BranchInfo> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(options.parentId)}/branch`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: options.name,
        ifExists: options.ifExists ?? 'reuse',
      }),
    },
  )
  return (await response.json()) as BranchInfo
}

export async function resetBranch(options: {
  parentId: string
  name: string
}): Promise<BranchInfo> {
  // Reset is the ifExists='reset' path of the same by-name create endpoint:
  // re-fork the branch from the parent's current state.
  return createBranch({ ...options, ifExists: 'reset' })
}

export async function deleteBranch(options: {
  parentId: string
  name: string
}): Promise<void> {
  await keyFetch(
    `/v1/databases/${encodeURIComponent(options.parentId)}/branches/` +
      encodeURIComponent(options.name),
    { method: 'DELETE' },
  )
}

export async function listBranches(parentId: string): Promise<BranchInfo[]> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(parentId)}/branches`,
  )
  const data = (await response.json()) as { branches: BranchInfo[] }
  return data.branches
}

export type PoolerSyncSkipReason =
  | 'no_password'
  | 'expired'
  | 'unsupported_auth'
  | 'unsupported_name'
  | 'reserved_name'
  | 'host_not_reachable_from_pooler'

export type PoolerSyncResult = {
  databaseId: string
  applied: boolean
  synced: Array<{ username: string }>
  skipped: Array<{
    username: string
    reason: PoolerSyncSkipReason
    detail: string
  }>
  warnings: Array<{
    username: string
    reason: 'shadowed_by_anonymous_account'
    detail: string
  }>
  poolers: Array<{
    pooler: 'proxysql' | 'pgbouncer' | 'host-pgbouncer'
    applied: boolean
    detail: string
  }>
}

// Copy the database's SQL-created login users into its connection pooler so
// the pooled connection string accepts them. No body: the cloud reads the users
// from the engine itself, and no password crosses the wire.
export async function syncPoolerUsers(id: string): Promise<PoolerSyncResult> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(id)}/pooler/sync-users`,
    { method: 'POST' },
  )
  return (await response.json()) as PoolerSyncResult
}

// ─── Migration (import an external database INTO a cloud database) ───────────
//
// Contract mirrors layerbase-cloud src/api/databases/import-export.ts:
//   POST /v1/databases/:id/migrate-preflight   (connection-string sources only)
//   POST /v1/databases/:id/migrate-from-source (202 + runId)
//   GET  /v1/databases/:id/migration-runs/:runId (poll)
//   POST /v1/migrations/discover               (api-key source listing)
// All are /v1-only, so they run through keyFetch (headless key required).

// Successful preflight (HTTP 200). A failed preflight (bad creds / unreachable
// source) comes back as a non-2xx and is thrown as a CloudApiError instead.
export type MigratePreflightResult = {
  ok: boolean
  provider?: string
  rewritten?: boolean
  note?: string | null
  serverVersionNum?: number | null
  sizeBytes?: number | null
}

export async function migratePreflight(options: {
  targetId: string
  connectionString: string
}): Promise<MigratePreflightResult> {
  const response = await migrationFetch(
    `/v1/databases/${encodeURIComponent(options.targetId)}/migrate-preflight`,
    {
      method: 'POST',
      body: JSON.stringify({ connectionString: options.connectionString }),
    },
  )
  return (await response.json()) as MigratePreflightResult
}

// Non-secret reference to one discoverable source database (the API key never
// travels in it). Shape mirrors the cloud MigrationSourceRef.
export type MigrationSourceRef = {
  projectId?: string
  branchId?: string
  database?: string
  role?: string
  databaseId?: string
  environmentId?: string
  serviceId?: string
  appId?: string
  indexName?: string
  label?: string
}

export type DiscoveredSource = {
  ref: MigrationSourceRef
  label: string
  engine: string
  sizeHint?: number | null
  branchCount?: number
}

export async function discoverSources(options: {
  provider: string
  apiKey: string
  apiKeyId?: string
}): Promise<{
  provider: string
  engine: string
  databases: DiscoveredSource[]
}> {
  const body: Record<string, unknown> = {
    provider: options.provider,
    apiKey: options.apiKey,
  }
  if (options.apiKeyId) body.apiKeyId = options.apiKeyId
  const response = await migrationFetch('/v1/migrations/discover', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return (await response.json()) as {
    provider: string
    engine: string
    databases: DiscoveredSource[]
  }
}

export type MigrationStartResult = {
  runId: string
  status: string
  databaseId: string
}

// The body is EITHER { connectionString } (paste sources) or
// { provider, apiKey, apiKeyId?, sourceSecret?, sourceRef } (api-key sources).
// Kept as an opaque record so the credential shaping lives in the command layer.
export async function migrateFromSource(options: {
  targetId: string
  body: Record<string, unknown>
}): Promise<MigrationStartResult> {
  const response = await migrationFetch(
    `/v1/databases/${encodeURIComponent(options.targetId)}/migrate-from-source`,
    { method: 'POST', body: JSON.stringify(options.body) },
  )
  return (await response.json()) as MigrationStartResult
}

export type MigrationRun = {
  id: string
  databaseId: string
  status: string
  sourceProvider: string | null
  bytesEstimated: number | null
  error: string | null
  report: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export async function getMigrationRun(options: {
  targetId: string
  runId: string
}): Promise<MigrationRun> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(options.targetId)}/migration-runs/` +
      encodeURIComponent(options.runId),
  )
  return (await response.json()) as MigrationRun
}

// ─── Dump-file import (whole-DB restore via presigned R2 upload) ─────────────
//
//   POST /v1/databases/:id/import/presign  -> presigned PUT URL + r2Key
//   PUT  <uploadUrl>                        (the file bytes, unauthenticated)
//   POST /v1/databases/:id/import/from-r2  -> synchronous restore + report

export type PresignImportResult = {
  uploadUrl: string
  r2Key: string
  maxBytes: number
  /** The limit for a whole-database file; an older server omits it. */
  restoreMaxBytes?: number
  expiresInSeconds: number
}

export async function presignImport(
  targetId: string,
): Promise<PresignImportResult> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(targetId)}/import/presign`,
    { method: 'POST', body: JSON.stringify({}) },
  )
  return (await response.json()) as PresignImportResult
}

// PUT the dump bytes straight to R2. The URL is presigned (bucket + key +
// expiry only, no signed content-type), so this carries NO Authorization
// header - it must not, or the signature check fails. A non-2xx becomes a
// CloudApiError so the command layer reports it uniformly.
export async function uploadToPresignedUrl(
  url: string,
  body: Blob | Buffer | Uint8Array,
): Promise<void> {
  let response: Response
  try {
    response = await fetch(url, { method: 'PUT', body })
  } catch (error) {
    throw new CloudApiError({
      status: 0,
      message: `Upload failed: ${error instanceof Error ? error.message : 'network error'}`,
    })
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new CloudApiError({
      status: response.status,
      message:
        `Upload to storage failed (HTTP ${response.status}).` +
        (detail ? ` ${detail.slice(0, 200)}` : ''),
    })
  }
}

export type ImportFromR2Result = {
  message: string
  database: string
  engine: string
  bytesUploaded: number
  /** Rows may have stayed behind in the source's -wal file. */
  fileWarning?: string
  /** Tables whose writes fail: the file needs functions the server lacks. */
  writeWarning?: { missing: string[]; tables: string[] }
}

export async function importFromR2(options: {
  targetId: string
  r2Key: string
}): Promise<ImportFromR2Result> {
  const response = await keyFetch(
    `/v1/databases/${encodeURIComponent(options.targetId)}/import/from-r2`,
    { method: 'POST', body: JSON.stringify({ r2Key: options.r2Key }) },
  )
  return (await response.json()) as ImportFromR2Result
}
