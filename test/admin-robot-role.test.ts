import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools } from './audience-fixtures'
import {
  admin,
  type Browser,
  botTokenContext,
  createdBotId,
  flashNavigation,
  formValue,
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
  const response = await owner.post(bots, { action: 'token', id, name, ...(await botTokenContext(id)) })
  expect(response.status).toBe(303)
  const landing = await owner.request(location(response), { headers: flashNavigation })
  expect(landing.status).toBe(200)
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await landing.text())?.[1]
  if (!token) throw new Error('Expected a one-time robot credential')
  return token
}

it('rejects stale credential forms even after the robot returns to the same role', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin)
  expect((await owner.post(bots, { action: 'create', name: 'Stale form robot' })).status).toBe(303)
  const id = await createdBotId('Stale form robot')
  const path = `${bots}?bot=${id}`
  const response = await owner.request(path)
  expect(response.status).toBe(200)
  const page = await response.text()
  const form = Array.from(page.matchAll(/<form\b[^>]*>.*?<\/form>/gs), ([html]) => html).find((html) =>
    /name="action" value="token"/.test(html),
  )
  if (!form) throw new Error('Expected the credential form')
  const stale = { role: formValue(form, 'role'), generation: formValue(form, 'generation') }
  expect(stale.role).toBe('member')
  const snapshot = async () => {
    const [tokens, audit] = await db.batch([
      db.prepare('SELECT id, member_id, revoked_at FROM api_tokens ORDER BY id'),
      db.prepare('SELECT id, action, detail_json FROM audit_log ORDER BY id'),
    ])
    return [tokens.results, audit.results]
  }
  expect((await owner.post(path, { action: 'role', id, role: 'admin' })).status).toBe(303)
  let before = await snapshot()
  expect((await owner.post(path, { action: 'token', id, name: 'Stale member', ...stale })).status).toBe(303)
  expect(await snapshot()).toEqual(before)
  const current = await botTokenContext(id)
  expect(
    (
      await owner.post(path, {
        action: 'token',
        id,
        name: 'Wrong role',
        ...current,
        role: 'member',
      })
    ).status,
  ).toBe(303)
  expect(await snapshot()).toEqual(before)
  expect((await owner.post(path, { action: 'role', id, role: 'member' })).status).toBe(303)
  before = await snapshot()
  expect((await owner.post(path, { action: 'token', id, name: 'Old generation', ...stale })).status).toBe(303)
  expect(await snapshot()).toEqual(before)
  const fresh = await mint(owner, id, 'Fresh credential')
  expect(fresh).toMatch(/^fgt_/)
})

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
  ).toMatchObject({ revision: 1, url: `${read}/a/${slug}/`, audience: { internalAccess: 'none' } })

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
