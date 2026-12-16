import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { apiAccess, forgeTools, oauthAccess } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { createdBotId, flashNavigation, location, runtime, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & { DB: D1Database }

it('limits global publication to reading and publishing, with live revocation', async () => {
  const fixture = await groupFixture()
  const { owner: browser, send } = fixture
  const owner = forgeTools(send, await apiAccess(browser))
  const guest = await addMember(fixture, 'publication-guest')
  const group = await createGroup(browser, 'publication-partners', 'Partners')
  await groupChange(browser, group, 'add-member', { memberId: guest.id })
  const external = forgeTools(send, await oauthAccess(send, guest.browser))
  async function tokenForRobot(id: string) {
    const issued = await browser.post('/admin/bots', { action: 'token', id, name: 'Token' })
    const page = await browser.request(location(issued), { headers: flashNavigation })
    const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await page.text())?.[1]
    if (!token) throw new Error('Expected robot token')
    return token
  }
  async function robot(name: string) {
    expect((await browser.post('/admin/bots', { action: 'create', name })).status).toBe(303)
    const id = await createdBotId(name)
    const token = await tokenForRobot(id)
    return { id, token, call: forgeTools(send, token) }
  }
  const bot = await robot('Publication robot')
  const normal = await robot('Ordinary robot')
  const slug = 'global-publication-private'
  const groups = [{ group: 'publication-partners', access: 'reader' }]
  expect(
    await owner('publish', {
      slug,
      mode: 'replace',
      files: [{ path: 'index.html', content: 'first' }],
      audience: { internalAccess: 'none', groups },
    }),
  ).toMatchObject({ revision: 1 })
  const link = await owner('create_share_link', { slug, label: 'Review' })
  expect(await normal.call('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
  expect(await external('get_artefact', { slug })).not.toHaveProperty('publicationAudience')
  await owner('publish', {
    slug: 'ordinary-reader',
    mode: 'replace',
    files: [{ path: 'index.html', content: 'shared' }],
    audience: { internalAccess: 'reader' },
  })
  expect(await normal.call('get_artefact', { slug: 'ordinary-reader' })).not.toHaveProperty(
    'publicationAudience',
  )
  await db.prepare('UPDATE members SET global_publication = 1 WHERE id = ?').bind(bot.id).run()
  const details = await bot.call('get_artefact', { slug })
  expect(details).toMatchObject({
    revision: 1,
    visibility: 'private',
    access: 'reader',
    publicationAudience: {
      internalAccess: 'none',
      groups,
      activeShareLinks: [{ id: link.id, label: 'Review' }],
    },
  })
  expect(JSON.stringify(details.publicationAudience)).not.toContain(link.url)
  expect((await bot.call('list_artefacts')).artefacts).toEqual(
    expect.arrayContaining([expect.objectContaining({ slug, access: 'reader' })]),
  )
  expect(await bot.call('read_file', { slug, path: 'index.html' })).toMatchObject({ text: 'first' })
  const content = 'uploaded'
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)))]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')
  const receipt = await bot.call('create_uploads', {
    slug,
    files: [{ path: 'index.html', size: content.length, sha256: hash }],
  })
  expect(
    (
      await send(receipt.files[0].url, {
        method: 'PUT',
        headers: { 'content-length': String(content.length) },
        body: content,
      })
    ).status,
  ).toBe(204)
  await db.prepare('UPDATE members SET global_publication = 0 WHERE id = ?').bind(bot.id).run()
  expect(
    await bot.call('publish', {
      slug,
      mode: 'merge',
      files: [{ path: 'index.html', uploadId: receipt.files[0].uploadId }],
      expectedRevision: 1,
    }),
  ).toMatchObject({ error: 'conflict' })
  expect(
    await db
      .prepare('SELECT state FROM uploads WHERE upload_id = ?')
      .bind(receipt.files[0].uploadId)
      .first('state'),
  ).toBe('stored')
  await db.prepare('UPDATE members SET global_publication = 1 WHERE id = ?').bind(bot.id).run()
  expect(
    await bot.call('publish', {
      slug,
      mode: 'merge',
      files: [{ path: 'index.html', uploadId: receipt.files[0].uploadId }],
      expectedRevision: 1,
    }),
  ).toMatchObject({ revision: 2 })
  expect(
    await bot.call('edit_file', {
      slug,
      path: 'index.html',
      oldText: 'uploaded',
      newText: 'edited',
      expectedRevision: 2,
    }),
  ).toMatchObject({ revision: 3 })
  for (const [tool, args] of [
    ['set_audience', { slug, groups: [] }],
    ['set_visibility', { slug, visibility: 'public' }],
    ['list_share_links', { slug }],
    ['get_share_link', { id: link.id }],
    ['create_share_link', { slug }],
    ['revoke_share_link', { id: link.id }],
    ['delete_artefact', { slug }],
    ['restore_revision', { slug, revision: 1 }],
    ['set_artefact_tags', { slug, tags: [] }],
    ['publish', { slug, mode: 'merge', files: [], audience: { groups: [] }, expectedRevision: 3 }],
  ] as const)
    expect(await bot.call(tool, args)).toMatchObject({ error: 'forbidden' })
  let revokedAtCommit = false
  const raceDb = new Proxy(db, {
    get(target, property) {
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (!revokedAtCommit) {
            revokedAtCommit = true
            await db.prepare('UPDATE members SET global_publication = 0 WHERE id = ?').bind(bot.id).run()
          }
          return target.batch(statements)
        }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const racingBot = forgeTools(runtime({ DB: raceDb }), bot.token)
  expect(
    await racingBot('publish', {
      slug,
      mode: 'merge',
      files: [{ path: 'index.html', content: 'denied' }],
      expectedRevision: 3,
    }),
  ).toMatchObject({ error: 'conflict' })
  expect(revokedAtCommit).toBe(true)
  expect(await owner('read_file', { slug, path: 'index.html' })).toMatchObject({
    text: 'edited',
    revision: 3,
  })
  expect(await bot.call('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
  expect(await bot.call('read_file', { slug, path: 'index.html' })).toMatchObject({ error: 'not_found' })
  await db.prepare('UPDATE members SET global_publication = 1 WHERE id = ?').bind(bot.id).run()
  let interleaved = false
  const snapshotDb = new Proxy(db, {
    get(target, property) {
      if (property !== 'prepare') {
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      }
      return (sql: string) => {
        const statement = target.prepare(sql)
        if (!sql.includes('publicationLinksJson')) return statement
        return {
          bind: (...args: unknown[]) => ({
            async first() {
              const row = await statement.bind(...args).first()
              expect(
                await owner('publish', {
                  slug,
                  mode: 'merge',
                  files: [{ path: 'index.html', content: 'new head' }],
                  audience: { internalAccess: 'reader', groups: [] },
                  expectedRevision: 3,
                }),
              ).toMatchObject({ revision: 4 })
              expect(await owner('set_visibility', { slug, visibility: 'public' })).toMatchObject({
                visibility: 'public',
              })
              await owner('revoke_share_link', { id: link.id })
              interleaved = true
              return row
            },
          }),
        }
      }
    },
  })
  const snapshotBot = forgeTools(runtime({ DB: snapshotDb }), bot.token)
  expect(await snapshotBot('get_artefact', { slug })).toMatchObject({
    revision: 3,
    visibility: 'private',
    publicationAudience: {
      internalAccess: 'none',
      groups,
      activeShareLinks: [{ id: link.id, label: 'Review' }],
    },
  })
  expect(interleaved).toBe(true)
  await owner('set_visibility', { slug, visibility: 'private' })
  await owner('set_audience', { slug, internalAccess: 'none', groups })
  await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(bot.id).run()
  await db.prepare("UPDATE members SET status = 'active' WHERE id = ?").bind(bot.id).run()
  const reinstated = forgeTools(send, await tokenForRobot(bot.id))
  expect(await reinstated('get_artefact', { slug })).toMatchObject({ error: 'not_found' })
})
