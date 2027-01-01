import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools, oauthAccess, signInToRead } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture, page } from './groups-helpers'
import { documentPage, expectEntryBody, formValue, location, navigation, read, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }

const path = 'index.html'
const files = (content: string) => [{ path, content }]
const canonical = (slug: string) => `${read}/a/${slug}/`
const detail = (slug: string) => `/artefacts/${slug}`
const catalogue = (filter: string) => `/artefacts?view=list&${filter}`
const listed = (html: string) =>
  Array.from(html.matchAll(/href="\/view\/([^/"?]+)"/g), ([, slug]) => slug).sort()

it('gives an external group reader precisely its private artefact and keeps existing sessions live', async () => {
  const fixture = await groupFixture({ SHORT_ORIGIN: 'https://short.example.com' })
  const { owner, send } = fixture
  const guest = await addMember(fixture, 'guest')
  const ordinary = await addMember(fixture, 'ordinary', 'internal')
  const partners = await createGroup(owner, 'partner-review', 'Partner reviewers')
  await createGroup(owner, 'other-review', 'Other reviewers')
  await groupChange(owner, partners, 'add-member', { memberId: guest.id })

  const own = forgeTools(send, await apiAccess(owner))
  const external = forgeTools(send, await oauthAccess(send, guest.browser))
  const outside = forgeTools(send, await apiAccess(ordinary.browser))
  const slug = 'partner-brief'
  const hidden = 'other-brief'
  const content = 'Partner brief body'
  const grant = { group: 'partner-review', access: 'reader' }
  const groups = [grant]
  const input = { slug, mode: 'replace', files: files(content), expectedRevision: 0 }
  expect(await own('publish', { ...input, audience: { internalAccess: 'none', groups } })).toEqual({
    revision: 1,
    url: canonical(slug),
    audience: {
      internalAccess: 'none',
      groups: [
        {
          ...grant,
          name: 'Partner reviewers',
          affiliation: 'external',
          kind: null,
          status: 'active',
          binding: null,
        },
      ],
    },
  })
  expect(
    await own('publish', {
      ...input,
      slug: hidden,
      files: files('Unrelated brief body'),
      audience: { internalAccess: 'none', groups: [{ group: 'other-review', access: 'reader' }] },
    }),
  ).toMatchObject({ revision: 1 })
  expect(await own('set_audience', { slug, groups: [{ ...grant, access: 'editor' }] })).toMatchObject({
    error: 'invalid_input',
  })
  const share = await own('create_share_link', { slug, label: 'Secret link label' })
  expect(share).toMatchObject({ url: expect.stringContaining(`/s/${slug}/`) })
  expect(await own('create_share_link', { slug: hidden })).toMatchObject({ id: expect.any(String) })

  const ownerPage = await page(owner, documentPage(slug))
  expect(ownerPage).toMatch(/<summary>Change group access<\/summary>[\s\S]*?partner-review reader/)
  expect(ownerPage).toContain('Secret link label')
  expect(ownerPage).not.toContain('name="inheritsAccess"')
  // The page, the list and the grid name the same facts; the page adds who reads a private document inside.
  const badges = ['private">Private', 'client">Client', 'shared">Share link']
    .map((badge) => `<span class="forge-badge forge-badge--${badge}</span>`)
    .join(' ')
  expect(ownerPage).toContain(badges)
  expect(ownerPage).toContain('Who can read this document: its owner, the administrators, ')
  for (const view of ['list', 'grid'])
    expect(await page(owner, `/artefacts?visibility=client&q=${slug}&view=${view}`)).toContain(badges)
  const guestPage = await page(guest.browser, documentPage(slug))
  expect(guestPage).toContain(`href="${canonical(slug)}"`)
  // Their own groups are not listed either: a slug often says the name.
  expect(guestPage).toContain('At least one external group has access.')
  expect(guestPage).toContain('1 active share link')
  expect(guestPage).toContain('<dt>Your access</dt><dd>Reader</dd>')
  expect(guestPage).toContain('<dt>Internal access</dt><dd>None</dd>')
  expect(guestPage).not.toMatch(
    /Secret link label|create-share|data-copy-share="|revoke-share|partner-review|Partner reviewers|other-review|name="(?:groups|grantSnapshot)"/,
  )
  expect(guestPage).not.toContain(share.url)
  expect(
    (
      await guest.browser.post(`${detail(slug)}/share-links/${share.id}/copy`, {
        artefactId: formValue(ownerPage, 'artefactId'),
      })
    ).status,
  ).toBe(404)
  expect(listed(await page(owner, catalogue('visibility=client&q=brief')))).toEqual([hidden, slug])
  for (const filter of ['visibility=client', 'visibility=shared', 'visibility=client&q=brief']) {
    expect(listed(await page(guest.browser, catalogue(filter)))).toEqual([slug])
  }
  expect(listed(await page(guest.browser, catalogue('visibility=internal')))).toEqual([])
  expect(listed(await page(ordinary.browser, catalogue('visibility=client')))).toEqual([])
  expect(await (await signInToRead(guest.browser, slug)).text()).toBe(content)
  await signInToRead(ordinary.browser, slug, 404)

  for (const [browser, denied] of [
    [guest.browser, hidden],
    [ordinary.browser, slug],
  ] as const) {
    for (const route of [documentPage, canonical]) {
      const missing = await browser.request(route('no-such-brief'), { headers: navigation })
      const refused = await browser.request(route(denied), { headers: navigation })
      expect(refused.status).toBe(404)
      expect(refused.status).toBe(missing.status)
      expect(await refused.text()).toBe(await missing.text())
    }
  }

  expect(await external('list_artefacts')).toMatchObject({ artefacts: [{ slug, access: 'reader' }] })
  const metadata = await external('get_artefact', { slug })
  expect(metadata).toMatchObject({ slug, visibility: 'private', access: 'reader', revision: 1 })
  expect(metadata).not.toHaveProperty('audience')
  expect(metadata).not.toHaveProperty('shareLinks')
  expect(await external('read_file', { slug, path })).toMatchObject({ text: content })
  expect(await external('list_revisions', { slug })).toMatchObject({ revisions: [{ number: 1 }] })
  for (const [call, denied] of [
    [external, hidden],
    [outside, slug],
  ] as const) {
    const missing = await call('get_artefact', { slug: 'no-such-brief' })
    expect(missing).toMatchObject({ error: 'not_found' })
    expect(await call('get_artefact', { slug: denied })).toEqual(missing)
  }
  for (const [tool, args] of [
    ['publish', { ...input, slug: 'refused-create' }],
    ['publish', { ...input, expectedRevision: 1 }],
    ['create_uploads', { slug, files: [{ path, size: 1, sha256: 'a'.repeat(64) }] }],
    ['set_audience', { slug, groups: [] }],
    ['create_share_link', { slug }],
    ['list_share_links', { slug }],
    ['get_share_link', { id: share.id }],
    ['list_short_links', {}],
    ['create_short_link', { target: 'https://destination.example.com/' }],
  ] as const) {
    expect(await external(tool, args)).toMatchObject({ error: 'forbidden' })
  }
  expect((await guest.browser.request('/tokens')).status).toBe(403)
  expect((await guest.browser.post('/tokens', { action: 'create', name: 'External token' })).status).toBe(403)
  expect((await guest.browser.request('/links')).status).toBe(403)

  const checkGuest = async (allowed: boolean) => {
    const status = allowed ? 200 : 404
    const file = await guest.browser.request(canonical(slug))
    expect(file.status).toBe(status)
    if (allowed) expect(await file.text()).toBe(content)
    expect((await guest.browser.request(documentPage(slug))).status).toBe(status)
    expect(await external('list_artefacts')).toMatchObject({ artefacts: allowed ? [{ slug }] : [] })
    expect(await external('get_artefact', { slug })).toMatchObject(
      allowed ? { access: 'reader' } : { error: 'not_found' },
    )
  }
  await groupChange(owner, partners, 'remove-member', { memberId: guest.id })
  await checkGuest(false)
  await groupChange(owner, partners, 'add-member', { memberId: guest.id })
  await checkGuest(true)

  const accessForm = {
    action: 'access',
    artefactId: formValue(ownerPage, 'artefactId'),
    visibility: 'private',
  }
  const setAccess = (values: Record<string, string>) =>
    owner.post(detail(slug), { ...accessForm, internalAccess: 'none', ...values })
  const grantSnapshot = async () => formValue(await page(owner, documentPage(slug)), 'grantSnapshot')
  const invalid = await setAccess({
    visibility: 'public',
    internalAccess: 'manager',
    groups: 'other-review reader\nunknown-group reader',
    grantSnapshot: await grantSnapshot(),
  })
  expect(invalid.status).toBe(400)
  expect(await own('get_artefact', { slug })).toMatchObject({
    visibility: 'private',
    audience: {
      internalAccess: 'none',
      groups: [
        {
          ...grant,
          name: 'Partner reviewers',
          affiliation: 'external',
          kind: null,
          status: 'active',
          binding: null,
        },
      ],
    },
  })
  const { results } = await db
    .prepare(`SELECT action FROM audit_log JOIN artefacts ON artefacts.id = audit_log.artefact_id
      WHERE artefacts.slug = ? AND action IN ('artefact.audience', 'artefact.visibility')`)
    .bind(slug)
    .all<{ action: string }>()
  expect(results).toEqual([{ action: 'artefact.audience' }])
  expect((await setAccess({})).status).toBe(303)
  await checkGuest(true)
  expect((await setAccess({ groups: '', grantSnapshot: await grantSnapshot() })).status).toBe(303)
  await checkGuest(false)
  expect(listed(await page(owner, catalogue('visibility=client')))).toEqual([hidden])
  expect(listed(await page(owner, catalogue('visibility=shared')))).toEqual([hidden, slug])
  expectEntryBody(await (await send(share.url)).text(), content)
  const partnerGrant = 'partner-review reader'
  const grantPartner = async (groupId: string) =>
    setAccess({
      groups: '',
      groupChoice: `partner-review ${groupId}`,
      groupAccess: 'reader',
      grantSnapshot: await grantSnapshot(),
    })
  expect((await grantPartner(partners.groupId)).status).toBe(303)
  await checkGuest(true)

  const staleSnapshot = await grantSnapshot()
  await groupChange(owner, partners, 'delete')
  await checkGuest(false)
  expect(await own('get_artefact', { slug })).toMatchObject({ audience: { groups: [] } })
  const replacement = await createGroup(owner, 'partner-review', 'Recreated group')
  expect(replacement.groupId).not.toBe(partners.groupId)
  await groupChange(owner, replacement, 'add-member', { memberId: guest.id })
  await checkGuest(false)
  const stale = await setAccess({ groups: partnerGrant, grantSnapshot: staleSnapshot })
  expect(stale.status).toBe(303)
  expect(await page(owner, location(stale))).toContain('The change conflicts with the current state.')
  expect(await own('get_artefact', { slug })).toMatchObject({
    visibility: 'private',
    audience: { internalAccess: 'none', groups: [] },
  })
  await checkGuest(false)
  expect(listed(await page(guest.browser, catalogue('visibility=client')))).toEqual([])
  expectEntryBody(await (await send(share.url)).text(), content)
  expect((await grantPartner(replacement.groupId)).status).toBe(303)
  await checkGuest(true)
})

it('copies a share only while the existing session has live manager access', async () => {
  const fixture = await groupFixture()
  const { owner, send } = fixture
  const manager = await addMember(fixture, 'share-manager', 'internal')
  const managers = await createGroup(owner, 'share-managers', 'Share managers', 'internal')
  await groupChange(owner, managers, 'add-member', { memberId: manager.id })
  const own = forgeTools(send, await apiAccess(owner))
  const slug = 'manager-copy'
  expect(
    await own('publish', {
      slug,
      mode: 'replace',
      files: files('Manager copy'),
      expectedRevision: 0,
      audience: { internalAccess: 'reader', groups: [{ group: 'share-managers', access: 'manager' }] },
    }),
  ).toMatchObject({ revision: 1 })
  const share = await own('create_share_link', { slug, label: 'Manager copy link' })
  const ownerPage = await page(owner, documentPage(slug))
  const artefactId = formValue(ownerPage, 'artefactId')
  const copy = `${detail(slug)}/share-links/${share.id}/copy`
  const managerPage = await page(manager.browser, documentPage(slug))
  expect(managerPage).toContain(`data-copy-share="${copy}"`)
  expect(managerPage).not.toContain(share.url)
  const allowed = await manager.browser.post(copy, { artefactId })
  expect(allowed.status).toBe(200)
  expect(await allowed.json()).toEqual({ url: share.url })

  await groupChange(owner, managers, 'remove-member', { memberId: manager.id })
  const readerPage = await page(manager.browser, documentPage(slug))
  expect(readerPage).not.toContain('Manager copy link')
  expect(readerPage).not.toContain('data-copy-share="')
  expect(readerPage).not.toContain(share.url)
  const refused = await manager.browser.post(copy, { artefactId })
  expect(refused.status).toBe(404)
  expect(await refused.text()).not.toContain(share.url)
})

it('uses the highest live access and reserves transfer to the owner and admins', async () => {
  const fixture = await groupFixture()
  const { send, owner: administrator } = fixture
  const owner = await addMember(fixture, 'brief-owner', 'internal')
  const reader = await addMember(fixture, 'brief-reader', 'internal')
  const editor = await addMember(fixture, 'brief-editor', 'internal')
  const manager = await addMember(fixture, 'brief-manager', 'internal')
  const review = await createGroup(administrator, 'reviewers', 'Reviewers', 'internal')
  const editing = await createGroup(administrator, 'editors', 'Editors', 'internal')
  const managing = await createGroup(administrator, 'managers', 'Managers', 'internal')
  for (const who of [reader, editor, manager]) {
    await groupChange(administrator, review, 'add-member', { memberId: who.id })
  }
  await groupChange(administrator, editing, 'add-member', { memberId: editor.id })
  await groupChange(administrator, editing, 'add-member', { memberId: manager.id })
  await groupChange(administrator, managing, 'add-member', { memberId: manager.id })
  const own = forgeTools(send, await apiAccess(owner.browser))
  const slug = 'internal-brief'
  const input = { slug, mode: 'replace', files: files('First revision') }
  expect(
    await own('publish', {
      ...input,
      audience: {
        internalAccess: 'none',
        groups: [
          { group: 'reviewers', access: 'reader' },
          { group: 'editors', access: 'editor' },
          { group: 'managers', access: 'manager' },
        ],
      },
    }),
  ).toMatchObject({ revision: 1 })

  const artefactId = formValue(await page(owner.browser, documentPage(slug)), 'artefactId')
  const transfer = (expectedOwnerId: string, newOwnerId: string) => ({
    action: 'transfer',
    artefactId,
    expectedOwnerId,
    newOwnerId,
  })
  const readOnly = forgeTools(send, await apiAccess(reader.browser))
  for (const [who, access] of [
    [reader, 'reader'],
    [editor, 'editor'],
    [manager, 'manager'],
  ] as const) {
    const call = access === 'reader' ? readOnly : forgeTools(send, await apiAccess(who.browser))
    expect(await call('get_artefact', { slug })).toMatchObject({ access })
    expect((await who.browser.post(detail(slug), transfer(owner.id, who.id))).status).toBe(404)
    expect(await call('publish', { ...input, files: files(access) })).toMatchObject(
      access === 'reader' ? { error: 'forbidden' } : { revision: access === 'editor' ? 2 : 3 },
    )
    if (access !== 'manager') {
      expect(await call('publish', { ...input, audience: { groups: [] } })).toMatchObject({
        error: 'forbidden',
      })
      expect(await call('set_audience', { slug, groups: [] })).toMatchObject({ error: 'forbidden' })
      expect(await call('create_share_link', { slug })).toMatchObject({ error: 'forbidden' })
      continue
    }
    const share = await call('create_share_link', { slug })
    expectEntryBody(await (await send(share.url)).text(), 'manager')
    expect(await call('set_audience', { slug, internalAccess: 'editor' })).toMatchObject({
      internalAccess: 'editor',
    })
    expect(await readOnly('get_artefact', { slug })).toMatchObject({ access: 'editor' })
    expect(await call('revoke_share_link', { id: share.id })).toEqual({})
    expect((await send(share.url)).status).toBe(404)
    const remaining = [{ group: 'reviewers', access: 'reader' }]
    expect(await call('set_audience', { slug, internalAccess: 'none', groups: remaining })).toEqual({
      internalAccess: 'none',
      groups: [
        {
          ...remaining[0],
          name: 'Reviewers',
          affiliation: 'internal',
          kind: null,
          status: 'active',
          binding: null,
        },
      ],
    })
    expect(await call('get_artefact', { slug })).toMatchObject({ access: 'reader' })
    expect(await call('set_audience', { slug, groups: [] })).toMatchObject({ error: 'forbidden' })
  }
  expect((await owner.browser.post(detail(slug), transfer(owner.id, reader.id))).status).toBe(303)
  expect(await own('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
  expect((await administrator.post(detail(slug), transfer(reader.id, owner.id))).status).toBe(303)
  expect(await own('get_artefact', { slug })).toMatchObject({ owner: { id: owner.id }, access: 'manager' })
})
