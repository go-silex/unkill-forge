import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { createGroup, groupFixture, page } from './groups-helpers'
import { documentPage, formValue, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const kinds = JSON.stringify([{ id: 'team', label: { en: 'Teams', fr: 'Équipes' } }])

for (const locale of ['en', 'fr'] as const) {
  it(`labels active group pickers and archived grants in ${locale}`, async () => {
    const { owner, send } = await groupFixture({
      GROUP_KINDS: kinds,
      LOCALE: locale,
    })
    const active = await createGroup(owner, 'active-team', 'Active team', 'internal')
    const archived = await createGroup(owner, 'former-team', 'Former team', 'internal')
    const unknown = await createGroup(owner, 'other-team', 'Other team', 'internal')
    const granted = await createGroup(owner, 'granted-team', 'Granted team', 'internal')
    await db.batch([
      db
        .prepare("UPDATE groups SET kind = 'team' WHERE id IN (?, ?, ?)")
        .bind(active.groupId, archived.groupId, granted.groupId),
      db.prepare("UPDATE groups SET kind = 'other' WHERE id = ?").bind(unknown.groupId),
    ])
    const own = forgeTools(send, await apiAccess(owner))
    await own('publish', {
      slug: 'picker-report',
      mode: 'replace',
      expectedRevision: 0,
      files: [{ path: 'index.html', content: 'Report' }],
      tags: ['type-report'],
      audience: {
        internalAccess: 'reader',
        groups: [
          { group: 'former-team', access: 'reader' },
          { group: 'granted-team', access: 'reader' },
          { group: 'other-team', access: 'reader' },
        ],
      },
    })
    await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(archived.groupId).run()
    const detail = await page(owner, documentPage('picker-report'))
    const picker = detail.match(/<select name="groupChoice">[\s\S]*?<\/select>/)?.[0] ?? ''
    expect(picker).toContain(locale === 'fr' ? 'Équipes' : 'Teams')
    expect(picker).toContain('active-team')
    expect(picker).not.toContain('former-team')
    expect(detail).toContain(locale === 'fr' ? 'Archivé · aucun accès actif' : 'Archived · no active access')
    const catalogue = await page(owner, '/artefacts')
    const filter = catalogue.match(/<select name="group">[\s\S]*?<\/select>/)?.[0] ?? ''
    expect(filter).toContain(locale === 'fr' ? 'Équipes' : 'Teams')
    expect(filter).toContain('granted-team')
    expect(filter).toContain('other-team')
    expect(filter).toContain('label="other"')
    expect(filter).not.toContain('former-team')
    expect(await page(owner, '/artefacts?group=former-team')).not.toContain('href="/view/picker-report"')
  })
}

it('does not retarget a selected group after archiving or slug reuse', async () => {
  const { owner, send } = await groupFixture()
  const original = await createGroup(owner, 'studio', 'Original studio', 'internal')
  const own = forgeTools(send, await apiAccess(owner))
  await own('publish', {
    slug: 'studio-report',
    mode: 'replace',
    expectedRevision: 0,
    files: [{ path: 'index.html', content: 'Report' }],
  })
  const path = '/artefacts/studio-report'
  const form = async (groupId: string) => {
    const html = await page(owner, documentPage('studio-report'))
    const groupChoice = `studio ${groupId}`
    expect(html).toContain(`value="${groupChoice}"`)
    return {
      action: 'access',
      artefactId: formValue(html, 'artefactId'),
      grantSnapshot: formValue(html, 'grantSnapshot'),
      visibility: 'private',
      internalAccess: 'none',
      groups: '',
      groupChoice,
      groupAccess: 'reader',
    }
  }
  const input = await form(original.groupId)
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(original.groupId).run()
  expect((await owner.post(path, input)).status).toBe(400)
  await db.prepare("UPDATE groups SET slug = 'older-studio' WHERE id = ?").bind(original.groupId).run()
  const replacement = await createGroup(owner, 'studio', 'New studio', 'internal')
  expect((await owner.post(path, input)).status).toBe(400)
  expect((await owner.post(path, { ...input, groupChoice: '', groups: 'studio reader' })).status).toBe(400)
  expect((await owner.post(path, await form(replacement.groupId))).status).toBe(303)
  expect(await own('get_artefact', { slug: 'studio-report' })).toMatchObject({
    audience: { groups: [{ group: 'studio', name: 'New studio', access: 'reader' }] },
  })
  const filter = (await page(owner, '/artefacts')).match(/<select name="group">[\s\S]*?<\/select>/)?.[0]
  expect(filter).toMatch(/<optgroup label="Uncategorized"><option value="studio"[^>]*>New studio/)
})

it('retains and removes historical grants, rejects new or changed archived grants, and protects stale forms', async () => {
  const { owner, send } = await groupFixture()
  const historical = await createGroup(owner, 'historical', 'Historical', 'internal')
  const forbidden = await createGroup(owner, 'forbidden', 'Forbidden', 'internal')
  const own = forgeTools(send, await apiAccess(owner))
  await own('publish', {
    slug: 'grant-report',
    mode: 'replace',
    expectedRevision: 0,
    files: [{ path: 'index.html', content: 'Report' }],
    audience: { internalAccess: 'reader', groups: [{ group: 'historical', access: 'reader' }] },
  })
  await db
    .prepare("UPDATE groups SET status = 'archived' WHERE id IN (?, ?)")
    .bind(historical.groupId, forbidden.groupId)
    .run()
  const path = '/artefacts/grant-report'
  const html = await page(owner, documentPage('grant-report'))
  const fields = {
    action: 'access',
    artefactId: formValue(html, 'artefactId'),
    grantSnapshot: formValue(html, 'grantSnapshot'),
    visibility: 'private',
    internalAccess: 'reader',
  }
  expect((await owner.post(path, { ...fields, groups: 'historical editor' })).status).toBe(400)
  expect((await owner.post(path, { ...fields, groups: 'historical reader\nforbidden reader' })).status).toBe(
    400,
  )
  expect((await owner.post(path, { ...fields, groups: 'historical reader' })).status).toBe(303)
  expect(
    (await owner.post(path, { ...fields, groups: 'historical reader', removeGroup: 'historical' })).status,
  ).toBe(303)
  const grants = await db
    .prepare('SELECT access FROM artefact_grants WHERE group_id = ?')
    .bind(historical.groupId)
    .all()
  expect(grants.results).toEqual([])
  const stale = await owner.post(path, { ...fields, groups: 'historical reader' })
  expect(stale.status).toBe(303)
  expect(await page(owner, stale.headers.get('location') ?? documentPage('grant-report'))).toContain(
    'The change conflicts with the current state.',
  )
})
