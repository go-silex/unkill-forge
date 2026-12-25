import { reset as deleteLiveObjects, env } from 'cloudflare:test'
import type { Env } from '../src/config'

const { DB, OAUTH_KV, BLOBS } = env as unknown as Env

// The runner's `reset()` deletes the storage of loaded objects only (cloudflare/workerd#8024), and each local
// binding is one object that workerd unloads when idle. Without these reads, an unloaded one keeps its data.
export async function reset() {
  await Promise.all([DB.prepare('SELECT 1').run(), OAUTH_KV.get('reset'), BLOBS.head('reset')])
  await deleteLiveObjects()
}
