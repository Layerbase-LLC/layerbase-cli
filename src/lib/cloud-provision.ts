import { listDatabases, webAppBaseUrl } from '@/lib/cloud-api'

// Some engines provision asynchronously, so the create response can come back
// while the database is still `provisioning`. Import refuses in that state, so
// callers wait here before loading data.
export const RUNNING_TIMEOUT_MS = 90_000
const RUNNING_INTERVAL_MS = 1_500

export async function waitForRunning(id: string): Promise<string> {
  const deadline = Date.now() + RUNNING_TIMEOUT_MS
  let status = 'provisioning'
  while (Date.now() < deadline) {
    const match = (await listDatabases()).find((db) => db.id === id)
    status = match?.status ?? status
    if (status === 'running') return status
    await new Promise((r) => setTimeout(r, RUNNING_INTERVAL_MS))
  }
  return status
}

// The link must point at the host the database was actually created on, so the
// base is resolved the same way the cloud client resolves it (--api-url flag >
// the logged-in host > LAYERBASE_API_URL / the default).
export async function dashboardUrl(id: string): Promise<string> {
  const base = await webAppBaseUrl()
  return new URL(`/cloud/${encodeURIComponent(id)}`, base).toString()
}
