import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import type { Role } from '../src/core'
import { admin, type Browser, flashNavigation, listedId, location, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const members = '/admin/members'
type Change = { action: 'remove'; expect?: 'active' } | { action: 'role'; role: Role }
const stepDowns: Change[] = [
  { action: 'remove' },
  { action: 'role', role: 'publisher' },
  { action: 'role', role: 'viewer' },
]

const change = (browser: Browser, id: string, step: Change) => browser.post(members, { ...step, id })

async function flashOf(browser: Browser, response: Response) {
  expect(response.status).toBe(303)
  const page = await browser.request(location(response), { headers: flashNavigation })
  expect(page.status).toBe(200)
  return page.text()
}

async function activeAdmins() {
  const { results } = await db
    .prepare("SELECT id FROM members WHERE status = 'active' AND role = 'admin' ORDER BY id")
    .all<{ id: string }>()
  return results.map(({ id }) => id)
}

async function snapshot() {
  const [rows, sessions, tokens, audit] = await db.batch([
    db.prepare('SELECT id, status, role, removed_at, generation FROM members ORDER BY id'),
    db.prepare('SELECT id_hash, revoked_at FROM sessions ORDER BY id_hash'),
    db.prepare('SELECT id, revoked_at FROM api_tokens ORDER BY id'),
    db.prepare('SELECT id, action FROM audit_log ORDER BY id'),
  ])
  return [rows.results, sessions.results, tokens.results, audit.results]
}

async function soleAdmin() {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const [ownerId] = await activeAdmins()
  if (!ownerId) throw new Error('Expected the bootstrap admin')
  return { send, idp, owner, ownerId }
}

async function twoAdmins() {
  const { send, idp, owner, ownerId } = await soleAdmin()
  const deputy = await idp.signedIn(send, 'deputy')
  const deputyId = await listedId(owner, members, 'deputy@example.test')
  const promoted = await flashOf(owner, await change(owner, deputyId, { action: 'role', role: 'admin' }))
  expect(promoted).toContain('Role changed.')
  expect(await activeAdmins()).toEqual([ownerId, deputyId].sort())
  return { owner, ownerId, deputy, deputyId }
}

it('refuses to remove or demote the last active admin without changing members, credentials or audit', async () => {
  const { owner, ownerId } = await soleAdmin()
  expect((await owner.post('/tokens', { action: 'create', name: 'Owner token' })).status).toBe(303)
  const before = await snapshot()
  for (const step of [...stepDowns, { action: 'remove', expect: 'active' } as const]) {
    expect(await flashOf(owner, await change(owner, ownerId, step))).toContain('Member action not allowed')
    expect(await snapshot()).toEqual(before)
  }
  expect((await owner.request(members)).status).toBe(200)
})

it.each(stepDowns)('applies %o to an admin while another active admin remains', async (step) => {
  const { owner, ownerId, deputyId } = await twoAdmins()
  await change(owner, deputyId, step)
  expect(await activeAdmins()).toEqual([ownerId])
  // The remaining admin is now the last one.
  const before = await snapshot()
  expect(await flashOf(owner, await change(owner, ownerId, step))).toContain('Member action not allowed')
  expect(await snapshot()).toEqual(before)
})

it.each(stepDowns)('applies %o to the acting admin while another active admin remains', async (step) => {
  const { owner, ownerId, deputyId } = await twoAdmins()
  expect((await change(owner, ownerId, step)).status).toBe(303)
  expect(await activeAdmins()).toEqual([deputyId])
})

it.each(stepDowns)('keeps one active admin when two admins apply %o to themselves at once', async (step) => {
  const { owner, ownerId, deputy, deputyId } = await twoAdmins()
  const before = await snapshot()
  const responses = await Promise.all([change(owner, ownerId, step), change(deputy, deputyId, step)])
  expect(responses.map(({ status }) => status)).toEqual([303, 303])
  expect(await activeAdmins()).toHaveLength(1)
  const [, , , audit] = await snapshot()
  expect(audit).toHaveLength((before[3]?.length ?? 0) + 1)
})

it.each(stepDowns)('keeps one active admin when two admins apply %o to each other at once', async (step) => {
  const { owner, ownerId, deputy, deputyId } = await twoAdmins()
  await Promise.all([change(owner, deputyId, step), change(deputy, ownerId, step)])
  expect(await activeAdmins()).toHaveLength(1)
})
