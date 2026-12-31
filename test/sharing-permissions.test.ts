import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupsPath, identity, page } from './groups-helpers'
import {
  admin,
  type Browser,
  documentPage,
  formValue,
  type Handle,
  provider,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { DB: db } = env as typeof env & { DB: D1Database }
const detail = '/artefacts/plan'
const room = documentPage('plan')
const missing = 'Without the External sharing capability'
const refused = 'This would open new external access'

// One synthetic instance whose deployment settings change under the same sessions and tokens.
async function instance() {
  let current: Handle
  const send: Handle = (path, init) => current(path, init)
  const configure = (policy?: object, locale = 'en', overrides: object = {}) => {
    current = runtime({
      ADMIN_EMAILS: identity(admin).userinfo.email,
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, hostedDomains: ['example.com'], autoJoin: false }]),
      LOCALE: locale,
      ...(policy && { EXTERNAL_SHARING: JSON.stringify(policy) }),
      ...overrides,
    } as Parameters<typeof runtime>[0])
  }
  configure()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, identity(admin))
  return { send, idp, owner, configure }
}

async function rows(...queries: string[]) {
  return (await db.batch(queries.map((query) => db.prepare(query)))).map(({ results }) => results)
}
// Everything a change of external access could write on artefacts.
const routes = () =>
  rows(
    'SELECT visibility, internal_access, owner_id, current_revision FROM artefacts',
    'SELECT group_id, access FROM artefact_grants ORDER BY group_id',
    'SELECT id, revoked_at FROM share_links ORDER BY id',
    'SELECT id FROM audit_log WHERE artefact_id IS NOT NULL ORDER BY id',
  )

async function expectRefusal(browser: Browser, fields: Record<string, string>, text = refused) {
  const before = await routes()
  const response = await browser.post(detail, fields)
  expect(response.status).toBe(403)
  expect(await response.text()).toContain(text)
  expect(await routes()).toEqual(before)
}

it('shows administrators whether the restriction is off, has no usable group or enables people', async () => {
  const fixture = await instance()
  const { owner, configure } = fixture
  const colleague = await addMember(fixture, 'colleague', 'internal')
  const group = await createGroup(owner, 'sharing', 'Sharing group', 'internal')
  const outside = await createGroup(owner, 'clients', 'Client group', 'external')
  const policy = { restricted: true, group: group.groupId }

  expect(await page(owner, groupsPath)).toContain('External sharing is not restricted on this instance')
  expect(await page(colleague.browser, groupsPath)).not.toContain('External sharing')
  expect(await page(owner, group.path)).not.toContain('External sharing')

  for (const unusable of [{ restricted: true }, { restricted: true, group: crypto.randomUUID() }]) {
    configure(unusable)
    expect(await page(owner, groupsPath)).toContain('no designated group exists')
  }
  configure({ restricted: true, group: outside.groupId })
  expect(await page(owner, groupsPath)).toContain('the designated group is not internal')

  configure(policy)
  expect(await page(owner, groupsPath)).toContain('Nobody can open new external access now')
  await groupChange(owner, group, 'add-member', { memberId: colleague.id })
  const enabled = await page(owner, groupsPath)
  expect(enabled).toContain('1 person can open new external access now')
  expect(enabled).toContain(`href="${group.path}"`)
  expect(await page(colleague.browser, groupsPath)).not.toContain('External sharing')
  expect(await page(owner, group.path)).toContain('This is the designated External sharing group')
  expect(await page(owner, outside.path)).not.toContain('designated External sharing group')

  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(group.groupId).run()
  expect(await page(owner, groupsPath)).toContain('the designated group is archived')
  expect(await page(owner, group.path)).toContain('the designated group is archived')
  configure(policy, 'fr')
  expect(await page(owner, groupsPath)).toContain('le groupe désigné est archivé')
  configure(undefined, 'fr')
  expect(await page(owner, groupsPath)).toContain('Le partage externe n’est pas restreint')
})

it('keeps a synced designated group read-only', async () => {
  const { owner, configure } = await instance()
  const group = await createGroup(owner, 'sharing', 'Sharing group', 'internal')
  await db.prepare("UPDATE groups SET provider = 'team' WHERE id = ?").bind(group.groupId).run()
  configure({ restricted: true, group: group.groupId })
  const html = await page(owner, group.path)
  expect(html).toContain('This is the designated External sharing group')
  expect(html).toContain('Membership is synced from the provider')
  expect(html).not.toContain('value="add-member"')
  expect((await owner.post(group.path, { action: 'delete', groupId: group.groupId })).status).toBe(403)
})

it('explains and applies a grant and a withdrawal in the same session and MCP connection', async () => {
  const fixture = await instance()
  const { owner, send, configure } = fixture
  const manager = await addMember(fixture, 'manager', 'internal')
  const editor = await addMember(fixture, 'editor', 'internal')
  const group = await createGroup(owner, 'sharing', 'Sharing group', 'internal')
  const outside = await createGroup(owner, 'clients', 'Client group', 'external')
  const offered = (group: { groupId: string }) => new RegExp(`<option value="[a-z]+ ${group.groupId}"`)
  const call = forgeTools(send, await apiAccess(manager.browser))
  const connection = forgeTools(send, await oauthAccess(send, manager.browser))
  const editorCall = forgeTools(send, await apiAccess(editor.browser))
  const files = [{ path: 'index.html', content: '<h1>Plan</h1>' }]
  await call('publish', { slug: 'plan', title: 'Plan', mode: 'replace', files })
  const open = await page(manager.browser, room)
  expect(open).not.toContain('External sharing')
  expect(open).toMatch(offered(outside))

  configure({ restricted: true, group: group.groupId })
  const html = await page(manager.browser, room)
  expect(html).toContain(missing)
  expect(html).toMatch(offered(group))
  expect(html).not.toMatch(offered(outside))
  const artefactId = formValue(html, 'artefactId')
  const link = { action: 'create-share', artefactId, label: '', key: '' }
  const access = {
    action: 'access',
    artefactId,
    visibility: 'public',
    internalAccess: 'editor',
    groups: '',
    grantSnapshot: formValue(html, 'grantSnapshot'),
  }
  await expectRefusal(manager.browser, link)
  await expectRefusal(manager.browser, access)

  // A lack of rank is another refusal: it names no capability, in Manage or MCP.
  expect(await page(editor.browser, room)).not.toContain('External sharing')
  const ranked = await editor.browser.post(detail, link)
  expect(ranked.status).toBe(404)
  expect(await ranked.text()).not.toContain('External sharing')
  const forbidden = await editorCall('create_share_link', { slug: 'plan' })
  expect(forbidden.error).toBe('forbidden')
  expect(forbidden).not.toHaveProperty('reason')

  const before = await routes()
  await groupChange(owner, group, 'add-member', { memberId: manager.id })
  expect(await routes()).toEqual(before)
  expect(await page(manager.browser, room)).toContain('you have the External sharing capability')
  expect((await manager.browser.post(detail, link)).status).toBe(303)
  expect((await connection('set_visibility', { slug: 'plan', visibility: 'public' })).visibility).toBe(
    'public',
  )
  const [{ id }] = (await connection('list_share_links', { slug: 'plan' })).shareLinks
  const saved = await page(manager.browser, room)

  const opened = await routes()
  await groupChange(owner, group, 'remove-member', { memberId: manager.id })
  expect(await routes()).toEqual(opened)
  // Public already, the artefact opens no other channel. The form was saved before the withdrawal.
  await expectRefusal(manager.browser, { ...link, artefactId: formValue(saved, 'artefactId') })
  for (const tools of [call, connection]) {
    expect(await tools('create_share_link', { slug: 'plan' })).toMatchObject({
      error: 'forbidden',
      reason: 'external_sharing',
      explanation: {
        en: expect.stringContaining(refused),
        fr: expect.stringContaining('Cette action ouvrirait un nouvel accès externe'),
      },
    })
  }
  expect(await routes()).toEqual(opened)
  configure({ restricted: true, group: group.groupId }, 'fr')
  await expectRefusal(manager.browser, link, 'Cette action ouvrirait un nouvel accès externe')
  expect(await page(manager.browser, room)).toContain('Sans l’autorisation de partage externe')

  // Editing for existing readers, forwarding the active link and reducing access stay allowed.
  const update = { slug: 'plan', title: 'Plan', mode: 'replace', files, expectedRevision: 1 }
  expect(await editorCall('publish', update)).toMatchObject({ revision: 2 })
  expect((await connection('get_share_link', { id })).url).toContain('/s/plan/')
  expect((await manager.browser.post(`${detail}/share-links/${id}/copy`, { artefactId })).status).toBe(200)
  expect((await connection('set_visibility', { slug: 'plan', visibility: 'private' })).visibility).toBe(
    'private',
  )
  await connection('revoke_share_link', { id })

  const entries = await db
    .prepare("SELECT action, detail_json FROM audit_log WHERE action LIKE 'group.member.%' ORDER BY rowid")
    .all<{ action: string; detail_json: string }>()
  expect(entries.results.map(({ action }) => action)).toEqual(['group.member.add', 'group.member.remove'])
  for (const { detail_json } of entries.results)
    expect(JSON.parse(detail_json)).toMatchObject({ id: group.groupId, memberId: manager.id })
})

it('states that a designated group also carries the access artefacts give it', async () => {
  const fixture = await instance()
  const { owner, send, configure } = fixture
  const reader = await addMember(fixture, 'reader', 'internal')
  const group = await createGroup(owner, 'sharing', 'Sharing group', 'internal')
  await groupChange(owner, group, 'add-member', { memberId: reader.id })
  const call = forgeTools(send, await apiAccess(owner))
  const files = [{ path: 'index.html', content: '<h1>Plan</h1>' }]
  const audience = { internalAccess: 'none', groups: [{ group: 'sharing', access: 'reader' }] }
  await call('publish', { slug: 'plan', title: 'Plan', mode: 'replace', files, audience })
  configure({ restricted: true, group: group.groupId })
  const html = await page(owner, group.path)
  expect(html).toContain('will lose any access documents give to this group')
  expect(html).toContain('any access documents give to this group ends')

  await page(reader.browser, room)
  await groupChange(owner, group, 'remove-member', { memberId: reader.id })
  expect((await reader.browser.request(room)).status).toBe(404)
  await groupChange(owner, group, 'add-member', { memberId: reader.id })
  await page(reader.browser, room)
  expect((await owner.post(group.path, { action: 'delete', groupId: group.groupId })).status).toBe(303)
  expect((await reader.browser.request(room)).status).toBe(404)
  expect(await page(owner, groupsPath)).toContain('no designated group exists')
})

it('keeps a short link on its share link without the capability and refuses to move it to another', async () => {
  const { owner, send, configure } = await instance()
  const call = forgeTools(send, await apiAccess(owner))
  const files = [{ path: 'index.html', content: '<h1>Plan</h1>' }]
  await call('publish', { slug: 'plan', title: 'Plan', mode: 'replace', files })
  const { url: first } = await call('create_share_link', { slug: 'plan' })
  const { url: second } = await call('create_share_link', { slug: 'plan' })
  const short = { SHORT_ORIGIN: 'https://short.forge.example' }
  configure(undefined, 'en', short)
  expect(await page(owner, '/links')).not.toContain('External sharing')
  expect((await owner.post('/links', { action: 'create', code: 'go', target: first })).status).toBe(303)

  configure({ restricted: true }, 'en', short)
  expect(await page(owner, '/links')).toContain('Pointing a short link at a share link needs')
  const html = await page(owner, '/links/go')
  expect(html).toContain('Keeping its current target')
  const retarget = (target: string) =>
    owner.post('/links/go', { action: 'retarget', id: formValue(html, 'id'), target })
  expect((await retarget(first)).status).toBe(303)
  const refusal = await retarget(second)
  expect(refusal.status).toBe(403)
  expect(await refusal.text()).toContain(refused)
  expect((await retarget('https://example.com/')).status).toBe(303)
})
