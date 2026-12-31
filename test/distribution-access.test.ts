import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import { createShareLink, publish } from '../src/core/artefacts'
import { catalogueCounts, searchArtefacts } from '../src/core/catalogue'
import { activeMember } from '../src/core/index'
import { createUploads } from '../src/core/uploads'
import { admin, configuredEnv, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

async function fixture() {
  const overrides = { PUBLIC_INDEX: 'true', REVISION_RETENTION: '2' }
  const env = configuredEnv(overrides)
  const config = configuration(env)
  if (!config) throw new Error('Expected valid test configuration')
  const core = { env, config }
  const db = env.DB
  const send = runtime(overrides)
  const idp = mockProvider()
  async function signIn(subject: string) {
    const browser = await idp.signedIn(send, subject)
    const identity = await db
      .prepare('SELECT id, generation FROM members WHERE email = ?')
      .bind(`${subject}@example.test`)
      .first<{ id: string; generation: number }>()
    const member = identity && (await activeMember(db, identity.id))
    if (!member || !identity) throw new Error('Expected an active member')
    return { browser, actor: { ...member, generation: identity.generation } }
  }
  const { actor: owner } = await signIn(admin)
  const { actor: colleague, browser } = await signIn('colleague')
  return { core, db, send, owner, colleague, browser }
}

it('filters and counts only readable artefacts with sharing independent of their audience', async () => {
  const { core, db, send, owner, colleague, browser } = await fixture()
  const cover = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+uoAAAAASUVORK5CYII='
  for (const slug of ['sample-private', 'sample-internal', 'sample-public']) {
    await publish(core, owner, {
      slug,
      mode: 'replace',
      files: [
        { path: 'index.html', content: slug },
        { path: 'og.png', encoding: 'base64', content: cover },
      ],
    })
    await createShareLink(core, owner, { slug })
  }
  await db.batch([
    db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = 'sample-private'"),
    db.prepare(
      "UPDATE artefacts SET visibility = 'public', internal_access = 'none' WHERE slug = 'sample-public'",
    ),
  ])

  expect(await catalogueCounts(core, owner)).toEqual({
    all: 3,
    private: 1,
    internal: 1,
    team: 0,
    client: 0,
    public: 1,
    shared: 3,
  })
  expect(await catalogueCounts(core, colleague)).toEqual({
    all: 2,
    private: 0,
    internal: 1,
    team: 0,
    client: 0,
    public: 1,
    shared: 2,
  })
  const browse = await searchArtefacts(core, colleague, new URLSearchParams(), 'shared')
  expect(browse.artefacts.map(({ level }) => level.scope).sort()).toEqual(['internal', 'public'])
  const search = await searchArtefacts(core, colleague, new URLSearchParams({ q: 'sample' }), 'shared')
  expect(search.artefacts.map(({ slug, level }) => [slug, level.scope, level.shared]).sort()).toEqual([
    ['sample-internal', 'internal', true],
    ['sample-public', 'public', true],
  ])
  expect((await searchArtefacts(core, colleague, new URLSearchParams(), 'private')).artefacts).toEqual([])

  const preview = '/_forge/preview/'
  const image = { headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'image' } }
  for (const slug of ['sample-private', 'absent']) {
    const response = await browser.request(preview + slug, image)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  }
  expect((await browser.request(`${preview}sample-internal`, image)).status).toBe(200)
  expect((await send(`${read}${preview}sample-internal`)).status).toBe(404)
  expect((await send(`${read}${preview}sample-public`)).status).toBe(200)
  await db
    .prepare("UPDATE members SET affiliation = 'external', role = 'viewer' WHERE id = ?")
    .bind(colleague.id)
    .run()
  expect(await catalogueCounts(core, colleague)).toEqual({
    all: 1,
    private: 0,
    internal: 0,
    team: 0,
    client: 0,
    public: 1,
    shared: 1,
  })
  expect((await browser.request(`${preview}sample-internal`, image)).status).toBe(404)
  expect((await browser.request(`${preview}sample-public`, image)).status).toBe(200)
})

it('reuses only readable retained uploads and verifies a PUT for an unreadable hash', async () => {
  const { core, db, send, owner, colleague } = await fixture()
  const content = 'Uploaded example'
  const size = content.length
  const slug = 'source'
  await publish(core, owner, { slug, mode: 'replace', files: [{ path: 'index.html', content }] })
  await publish(core, owner, { slug, mode: 'replace', files: [{ path: 'index.html', content: 'New head' }] })
  const sha256 = await db.prepare('SELECT sha256 FROM files WHERE revision = 1').first<string>('sha256')
  if (!sha256) throw new Error('Expected a retained source hash')
  const files = [{ path: 'file.txt', size, sha256 }]
  const issue = async (target: string) =>
    (await createUploads(core, colleague, { slug: target, files })).files[0]
  const put = (url: string, body: string) =>
    send(url, {
      method: 'PUT',
      headers: { 'Content-Length': String(body.length) },
      body,
    })

  expect(await issue('destination')).toMatchObject({ alreadyStored: true })
  const oneRevision = { ...core, config: { ...core.config, revisionRetention: 1 } }
  expect(
    (await createUploads(oneRevision, colleague, { slug: 'destination', files })).files[0],
  ).toMatchObject({ url: expect.any(String) })
  await db.prepare("UPDATE artefacts SET internal_access = 'reader' WHERE slug = 'source'").run()
  await expect(issue(slug)).rejects.toMatchObject({ code: 'forbidden' })
  await db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = 'source'").run()
  await expect(issue(slug)).rejects.toMatchObject({ code: 'conflict' })
  const wrong = await issue('destination')
  const correct = await issue('destination')
  const cancelled = await issue('destination')
  if (!('url' in wrong && 'url' in correct && 'url' in cancelled))
    throw new Error('Expected one-use PUT URLs')
  expect((await put(wrong.url, 'x'.repeat(size))).status).toBe(422)
  expect((await put(correct.url, content)).status).toBe(204)
  await db
    .prepare("UPDATE members SET affiliation = 'external', role = 'viewer' WHERE id = ?")
    .bind(colleague.id)
    .run()
  expect((await put(cancelled.url, content)).status).toBe(404)
  await expect(issue('destination')).rejects.toMatchObject({ code: 'forbidden' })
})
