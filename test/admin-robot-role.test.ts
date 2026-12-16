import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools } from './audience-fixtures'
import {
  admin,
  type Browser,
  createdBotId,
  flashNavigation,
  location,
  mcpCall,
  read,
  runtime,
  setupStorage,
  whoami,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const bots = '/admin/bots'
const { DB: db } = env as typeof env & { DB: D1Database }

async function mint(owner: Browser, id: string, name: string) {
  const response = await owner.post(bots, { action: 'token', id, name })
  expect(response.status).toBe(303)
  const landing = await owner.request(location(response), { headers: flashNavigation })
  expect(landing.status).toBe(200)
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await landing.text())?.[1]
  if (!token) throw new Error('Expected a one-time robot credential')
  return token
}

it('rotates robot credentials on role changes and grants only the current role’s access', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const member = await idp.signedIn(send, 'ordinary')
  const own = forgeTools(send, await apiAccess(owner))
  const slug = 'robot-private-fixture'
  const content = 'Synthetic private fixture'
  expect(
    await own('publish', {
      slug,
      mode: 'replace',
      expectedRevision: 0,
      files: [{ path: 'index.html', content }],
      audience: { internalAccess: 'none', groups: [] },
    }),
  ).toEqual({ revision: 1, url: `${read}/a/${slug}/` })

  expect((await owner.post(bots, { action: 'create', name: 'Role robot' })).status).toBe(303)
  const id = await createdBotId('Role robot')
  const first = await mint(owner, id, 'Member credential')
  expect(await whoami(send, first)).toMatchObject({ id, kind: 'bot', role: 'member' })
  const before = forgeTools(send, first)
  expect(await before('read_file', { slug, path: 'index.html' })).toMatchObject({ error: 'not_found' })
  expect((await member.post(bots, { action: 'role', id, role: 'admin' })).status).toBe(403)
  const botPost = await send(bots, {
    method: 'POST',
    headers: { authorization: `Bearer ${first}`, origin: 'https://manage.forge.example' },
    body: new URLSearchParams({ action: 'role', id, role: 'admin' }),
  })
  expect(location(botPost).pathname).toBe('/login')
  expect(await whoami(send, first)).toMatchObject({ role: 'member' })

  expect((await owner.post(bots, { action: 'role', id, role: 'admin' })).status).toBe(303)
  expect((await mcpCall(send, first)).status).toBe(401)
  const elevated = await mint(owner, id, 'Admin credential')
  expect(await whoami(send, elevated)).toMatchObject({ id, kind: 'bot', role: 'admin' })
  const adminTools = forgeTools(send, elevated)
  expect(await adminTools('read_file', { slug, path: 'index.html' })).toMatchObject({ text: content })
  const key = 'synthetic_robot_key_12345'
  expect(await adminTools('create_share_link', { slug, key })).toMatchObject({
    id: expect.any(String),
    url: `${read}/s/${slug}/${key}/`,
  })

  expect((await owner.post(bots, { action: 'role', id, role: 'member' })).status).toBe(303)
  expect((await mcpCall(send, elevated)).status).toBe(401)
  const demoted = await mint(owner, id, 'Demoted credential')
  expect(await whoami(send, demoted)).toMatchObject({ role: 'member' })
  expect(await forgeTools(send, demoted)('read_file', { slug, path: 'index.html' })).toMatchObject({
    error: 'not_found',
  })

  expect((await owner.post(bots, { action: 'role', id, role: 'admin' })).status).toBe(303)
  expect((await mcpCall(send, demoted)).status).toBe(401)
  const reElevated = await mint(owner, id, 'Second admin credential')
  expect(await whoami(send, reElevated)).toMatchObject({ role: 'admin' })
  expect((await owner.post(bots, { action: 'remove', id, expect: 'active' })).status).toBe(303)
  expect((await mcpCall(send, reElevated)).status).toBe(401)
  expect((await owner.post(bots, { action: 'reinstate', id })).status).toBe(303)
  expect((await mcpCall(send, reElevated)).status).toBe(401)
  const restored = await mint(owner, id, 'Reactivated credential')
  expect(await whoami(send, restored)).toMatchObject({ role: 'member' })
  expect(await forgeTools(send, restored)('read_file', { slug, path: 'index.html' })).toMatchObject({
    error: 'not_found',
  })

  const { results } = await db.prepare('SELECT action, detail_json FROM audit_log ORDER BY at, id').all<{
    action: string
    detail_json: string | null
  }>()
  const roleEvents = results.filter(
    (event) => event.action === 'member.role' && event.detail_json?.includes(id),
  )
  expect(roleEvents).toHaveLength(3)
  const audit = JSON.stringify(results)
  for (const secret of [first, elevated, demoted, reElevated, restored, key]) {
    expect(audit).not.toContain(secret)
  }
})
