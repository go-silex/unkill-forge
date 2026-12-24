import { abortAllDurableObjects, env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { reset } from './storage'

const { DB, OAUTH_KV, BLOBS } = env as unknown as Env

// Aborting unloads the binding objects at once, as ten idle seconds do; `evictAllDurableObjects()` never
// reaches them.
it.each([
  ['loaded', async () => {}],
  ['unloaded', abortAllDurableObjects],
])('empties every binding whose object is %s', async (_state, unload) => {
  await reset()
  await DB.exec('CREATE TABLE leftover (id INTEGER)')
  await OAUTH_KV.put('leftover', 'value')
  await BLOBS.put('leftover', 'value')
  await unload()
  await reset()
  expect({
    table: await DB.prepare("SELECT name FROM sqlite_master WHERE name = 'leftover'").first('name'),
    key: await OAUTH_KV.get('leftover'),
    blob: await BLOBS.head('leftover'),
  }).toEqual({ table: null, key: null, blob: null })
})
