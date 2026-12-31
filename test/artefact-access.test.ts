import { expect, it } from 'vitest'
import { apiAccess, forgeTools, oauthAccess, signInToRead } from './audience-fixtures'
import {
  admin,
  documentPage,
  expectEntryBody,
  formValue,
  listedId,
  navigation,
  read,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const members = '/admin/members'
const index = 'index.html'
const files = (content = '<h1>Release notes</h1>') => [{ path: index, content }]
const canonical = (slug: string) => `${read}/a/${slug}/`

it('enforces live audience changes on the read origin, Manage, and existing MCP credentials', async () => {
  const send = runtime({ PUBLIC_INDEX: 'true', SHORT_ORIGIN: 'https://short.example.com' })
  const idp = mockProvider()
  const administrator = await idp.signedIn(send, admin)
  const owner = await idp.signedIn(send, 'release-owner')
  const colleague = await idp.signedIn(send, 'colleague')
  const guest = await idp.signedIn(send, 'external')
  const guestId = await listedId(administrator, members, 'external@example.test')
  expect(
    (await administrator.post(members, { action: 'affiliation', id: guestId, affiliation: 'external' }))
      .status,
  ).toBe(303)
  const own = forgeTools(send, await oauthAccess(send, owner))
  const edit = forgeTools(send, await apiAccess(colleague))
  const external = forgeTools(send, await oauthAccess(send, guest))
  const manageAll = forgeTools(send, await apiAccess(administrator))
  const ownerId = await listedId(administrator, members, 'release-owner@example.test')
  const colleagueId = await listedId(administrator, members, 'colleague@example.test')
  const slug = 'release-notes'
  const path = `/artefacts/${slug}`
  const original = { slug, mode: 'replace', files: files(), tags: ['release'] }
  expect(await own('publish', original)).toEqual({ revision: 1, url: canonical(slug) })
  expect((await send(canonical(slug), { headers: navigation })).status).toBe(302)
  expect(await (await send(`${read}/?q=release`)).text()).not.toContain('release-notes')
  expect(await (await signInToRead(colleague, slug)).text()).toBe(files()[0].content)
  await signInToRead(guest, slug, 404)

  const ownership = { id: ownerId, active: true }
  expect(await own('get_artefact', { slug })).toMatchObject({
    owner: ownership,
    visibility: 'private',
    access: 'manager',
    audience: { internalAccess: 'editor' },
    shareLinks: [],
    tags: ['release'],
  })
  const editable = await edit('get_artefact', { slug })
  expect(editable).toMatchObject({ owner: ownership, access: 'editor', tags: ['release'] })
  expect(editable).not.toHaveProperty('audience')
  expect(editable).not.toHaveProperty('shareLinks')
  expect(await edit('list_artefacts', { tag: 'release' })).toMatchObject({
    artefacts: [{ slug, access: 'editor', owner: ownership }],
  })
  expect(await external('list_artefacts', { tag: 'release' })).toMatchObject({ artefacts: [] })
  expect(await external('whoami')).toMatchObject({ member: { role: 'member', affiliation: 'external' } })
  expect(await external('publish', { ...original, slug: 'denied-create' })).toMatchObject({
    error: 'forbidden',
  })
  expect(await external('create_short_link', { target: 'https://destination.example.com/' })).toMatchObject({
    error: 'forbidden',
  })
  expect((await guest.request('/tokens')).status).toBe(403)
  expect((await guest.post('/tokens', { action: 'create', name: 'External credential' })).status).toBe(403)
  expect((await guest.request('/links')).status).toBe(403)

  for (const [tool, args] of [
    ['set_visibility', { slug, visibility: 'public' }],
    ['set_audience', { slug, internalAccess: 'none' }],
    ['publish', { ...original, audience: { internalAccess: 'none' } }],
    ['create_share_link', { slug }],
  ] as const) {
    expect(await edit(tool, args)).toMatchObject({ error: 'forbidden' })
  }
  expect(await edit('publish', { ...original, files: files('<h1>Edited release notes</h1>') })).toMatchObject(
    {
      revision: 2,
    },
  )
  expect(await (await colleague.request(canonical(slug))).text()).toBe('<h1>Edited release notes</h1>')

  const artefactId = formValue(await (await owner.request(documentPage(slug))).text(), 'artefactId')
  const access = (visibility: string, internalAccess: string) => ({
    action: 'access',
    artefactId,
    visibility,
    internalAccess,
  })
  const transfer = (newOwnerId: string, expectedOwnerId = ownerId) => ({
    action: 'transfer',
    artefactId,
    expectedOwnerId,
    newOwnerId,
  })
  expect((await owner.post(path, access('private', 'reader'))).status).toBe(303)
  expect(await edit('get_artefact', { slug })).toMatchObject({ access: 'reader', revision: 2 })
  expect(await edit('list_revisions', { slug })).toMatchObject({ revisions: [{ number: 2 }, { number: 1 }] })
  expect(await edit('read_file', { slug, path: index, revision: 1 })).toMatchObject({
    text: files()[0].content,
  })
  expect(await edit('publish', original)).toMatchObject({ error: 'forbidden' })
  expect(await edit('set_artefact_tags', { slug, tags: [] })).toMatchObject({ error: 'forbidden' })
  const readerPage = await colleague.request(documentPage(slug))
  expect(readerPage.status).toBe(200)
  expect(await readerPage.text()).not.toMatch(
    /value="(?:tags|restore-revision|access|transfer|create-share)"/,
  )
  expect((await colleague.post(path, { action: 'tags', artefactId, tags: 'denied' })).status).toBe(404)

  expect(await own('set_audience', { slug, internalAccess: 'manager' })).toMatchObject({
    internalAccess: 'manager',
  })
  expect((await colleague.post(path, transfer(colleagueId))).status).toBe(404)
  expect(await edit('get_artefact', { slug })).toMatchObject({ owner: ownership, access: 'manager' })
  const share = await edit('create_share_link', { slug, label: 'Review copy' })
  expect(share).toMatchObject({ id: expect.any(String), url: expect.stringContaining(`/s/${slug}/`) })
  expect(await edit('get_artefact', { slug })).toMatchObject({
    audience: { internalAccess: 'manager' },
    shareLinks: [{ id: share.id, label: 'Review copy' }],
  })
  expect((await colleague.post(path, access('public', 'none'))).status).toBe(303)
  expectEntryBody(await (await send(canonical(slug))).text(), '<h1>Edited release notes</h1>')
  expect(await (await send(`${read}/?q=release`)).text()).toContain(`href="${canonical(slug)}"`)
  expect((await guest.request(documentPage(slug))).status).toBe(200)
  const publicMetadata = await external('get_artefact', { slug })
  expect(publicMetadata).toMatchObject({ owner: ownership, visibility: 'public', access: 'reader' })
  expect(publicMetadata).not.toHaveProperty('audience')
  expect(publicMetadata).not.toHaveProperty('shareLinks')
  expect(await external('read_file', { slug, path: index })).toMatchObject({
    text: '<h1>Edited release notes</h1>',
    revision: 2,
  })
  expect(await external('list_revisions', { slug })).toMatchObject({
    revisions: [{ number: 2 }, { number: 1 }],
  })
  expect(await external('create_share_link', { slug })).toMatchObject({ error: 'forbidden' })
  expect(await external('get_share_link', { id: share.id })).toMatchObject({ error: 'forbidden' })
  expect((await guest.request(`${path}/share-links/${share.id}`)).status).toBe(404)
  expect(await external('set_artefact_tags', { slug, tags: ['denied'] })).toMatchObject({
    error: 'forbidden',
  })
  expectEntryBody(await (await send(share.url)).text(), '<h1>Edited release notes</h1>')

  expect((await owner.post(path, access('private', 'none'))).status).toBe(303)
  expect(await external('publish', original)).toMatchObject({ error: 'forbidden' })
  expect(await external('set_audience', { slug, internalAccess: 'reader' })).toMatchObject({
    error: 'forbidden',
  })
  expect(
    await external('create_uploads', { slug, files: [{ path: index, size: 1, sha256: 'a'.repeat(64) }] }),
  ).toMatchObject({ error: 'forbidden' })
  expect(await external('list_short_links')).toMatchObject({ error: 'forbidden' })
  expect((await owner.post(path, transfer(colleagueId))).status).toBe(303)
  expect(await manageAll('get_artefact', { slug })).toMatchObject({
    owner: { id: colleagueId, active: true },
    access: 'manager',
    revision: 2,
    audience: { internalAccess: 'none' },
    shareLinks: [{ id: share.id }],
    tags: ['release'],
  })
  expect(await own('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
  expect(await edit('get_artefact', { slug })).toMatchObject({ access: 'manager' })
  expect((await administrator.post(path, transfer(ownerId, colleagueId))).status).toBe(303)
  expect(await own('get_artefact', { slug })).toMatchObject({ owner: ownership, access: 'manager' })
  expect(await own('rename_artefact', { slug, newSlug: 'renamed-release' })).toMatchObject({
    url: canonical('renamed-release'),
  })

  for (const [tool, args] of [
    ['get_artefact', {}],
    ['read_file', { path: index }],
    ['list_revisions', {}],
    ['list_share_links', {}],
  ] as const) {
    const missing = await edit(tool, { slug: 'nonexistent', ...args })
    expect(missing).toMatchObject({ error: 'not_found' })
    expect(await edit(tool, { slug: 'renamed-release', ...args })).toEqual(missing)
  }
  for (const tool of ['publish', 'create_uploads']) {
    const args = tool === 'publish' ? original : { files: [{ path: index, size: 1, sha256: 'a'.repeat(64) }] }
    const conflict = await edit(tool, { ...args, slug: 'renamed-release' })
    expect(conflict).toMatchObject({ error: 'conflict' })
    expect(conflict).not.toHaveProperty('currentRevision')
  }
  for (const browser of [colleague, guest]) {
    const missing = await browser.request(canonical('nonexistent'), { headers: navigation })
    expect(missing.status).toBe(404)
    const body = await missing.text()
    for (const name of [slug, 'renamed-release']) {
      const denied = await browser.request(canonical(name), { headers: navigation })
      expect(denied.status).toBe(404)
      expect([...denied.headers]).toEqual([...missing.headers])
      expect(await denied.text()).toBe(body)
    }
    const notFound = await browser.request(documentPage('nonexistent'))
    expect(notFound.status).toBe(404)
    const hidden = await browser.request(documentPage('renamed-release'))
    expect(hidden.status).toBe(404)
    expect(await hidden.text()).toBe(await notFound.text())
    const hiddenWrite = await browser.post('/artefacts/renamed-release', {
      action: 'tags',
      artefactId,
      tags: 'denied',
    })
    const missingWrite = await browser.post('/artefacts/nonexistent', {
      action: 'tags',
      artefactId,
      tags: 'denied',
    })
    expect(hiddenWrite.status).toBe(404)
    expect(await hiddenWrite.text()).toBe(await missingWrite.text())
    expect(await (await browser.request('/artefacts')).text()).not.toContain('renamed-release')
  }
  expect(await manageAll('list_artefacts')).toMatchObject({ artefacts: [{ slug: 'renamed-release' }] })
  await signInToRead(owner, 'renamed-release')
  const alias = await owner.request(canonical(slug), { headers: navigation })
  expect(alias.headers.get('location')).toBe('/a/renamed-release/')
  expect(await own('revoke_share_link', { id: share.id })).toEqual({})
  expect((await send(share.url)).status).toBe(404)
})

it('lets admins recover an inactive owner without broadening the artefact audience', async () => {
  const send = runtime()
  const idp = mockProvider()
  const administrator = await idp.signedIn(send, admin)
  const former = await idp.signedIn(send, 'former-owner')
  const successor = await idp.signedIn(send, 'successor')
  const ordinary = await idp.signedIn(send, 'colleague')
  const before = forgeTools(send, await apiAccess(former))
  const inspect = forgeTools(send, await apiAccess(administrator))
  const formerId = await listedId(administrator, members, 'former-owner@example.test')
  const successorId = await listedId(administrator, members, 'successor@example.test')
  const slug = 'recoverable'
  const owners = '/admin/owners'
  expect(
    await before('publish', {
      slug,
      title: 'Recovery fixture',
      mode: 'replace',
      files: files(),
      audience: { internalAccess: 'none' },
    }),
  ).toMatchObject({ revision: 1 })
  const share = await before('create_share_link', { slug })
  expect(
    (await administrator.post(members, { action: 'affiliation', id: formerId, affiliation: 'external' }))
      .status,
  ).toBe(303)
  expect((await former.request(documentPage(slug))).status).toBe(404)
  expect((await successor.request(documentPage(slug))).status).toBe(404)
  expect((await ordinary.request(owners)).status).toBe(403)
  expect(await inspect('get_artefact', { slug })).toMatchObject({ owner: { id: formerId, active: false } })
  const selected = await administrator.request(`${owners}?ownerFor=${slug}`)
  expect(selected.status).toBe(200)
  const html = await selected.text()
  expect(html).toContain('Recovery fixture')
  expect(html).toContain('>Inactive<')
  expect(html).toContain(`<option value="${successorId}">`)
  expect(html).not.toContain(`<option value="${formerId}">`)
  const response = await administrator.post(owners, {
    action: 'transfer',
    slug: formValue(html, 'slug'),
    artefactId: formValue(html, 'artefactId'),
    expectedOwnerId: formValue(html, 'expectedOwnerId'),
    newOwnerId: successorId,
  })
  expect(response.status).toBe(303)
  expect((await successor.request(documentPage(slug))).status).toBe(200)
  expect((await ordinary.request(documentPage(slug))).status).toBe(404)
  expect(await (await administrator.request(owners)).text()).not.toContain('Recovery fixture')
  expect(await inspect('get_artefact', { slug })).toMatchObject({
    owner: { id: successorId, active: true },
    audience: { internalAccess: 'none' },
    revision: 1,
    shareLinks: [{ id: share.id }],
  })
  expectEntryBody(await (await send(share.url)).text(), files()[0].content)
})
