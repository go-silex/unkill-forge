import { env } from 'cloudflare:test'
import { base64url } from 'jose'
import { expect, it } from 'vitest'
import { configuration, type Env } from '../src/config'
import type { Member } from '../src/core'
import { searchArtefacts } from '../src/core/catalogue'
import { admin, configuredEnv, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>

it('seeks through tied titles and timestamps across scopes, with or without search', async () => {
  await mockProvider().signedIn(runtime(), admin)
  const member = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?')
    .bind(`${admin}@example.test`)
    .first<Member>()
  const environment = configuredEnv()
  const config = configuration(environment)
  if (!member || !config) throw new Error('Expected authenticated admin')
  const core = { env: environment, config }
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 120)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('item-%03d', n),
      CASE WHEN n % 2 = 0 THEN 'Match' ELSE 'match' END,
      CASE WHEN n % 2 = 0 THEN 'public' ELSE 'private' END, 1, ?, 1, 1 FROM numbers`)
    .bind(member.id)
    .run()

  for (const sort of ['recent', 'title'] as const) {
    const expected = Array.from(
      { length: 120 },
      (_, i) => `item-${String(sort === 'title' ? i + 1 : 120 - i).padStart(3, '0')}`,
    )
    for (const query of ['', 'match']) {
      const params = new URLSearchParams({ sort, q: query })
      const first = await searchArtefacts(core, member, params)
      expect(first.sort).toBe(sort)
      expect(first.artefacts.map((item) => item.slug)).toEqual(expected.slice(0, 50))
      expect(first.nextCursor).toBeDefined()
      const second = await searchArtefacts(core, member, params, undefined, first.nextCursor)
      const third = await searchArtefacts(core, member, params, undefined, second.nextCursor)
      expect([...first.artefacts, ...second.artefacts, ...third.artefacts].map((item) => item.slug)).toEqual(
        expected,
      )
      expect(third.nextCursor).toBeUndefined()
      await expect(
        searchArtefacts(
          core,
          member,
          new URLSearchParams({ sort: sort === 'title' ? 'recent' : 'title', q: query }),
          undefined,
          first.nextCursor,
        ),
      ).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(searchArtefacts(core, member, params, 'public', first.nextCursor)).rejects.toMatchObject({
        code: 'invalid_input',
      })
    }
  }
  const params = new URLSearchParams({ q: 'match', sort: 'title' })
  for (const invalid of [
    base64url.encode(JSON.stringify(['match', null, 'slug-scan', 'old'])),
    base64url.encode(JSON.stringify(['', null, 'recent', 1, 'old'])),
    base64url.encode(JSON.stringify(['match', null, 'title', 'old', 'old'])),
    'v3.legacy-jwe',
    'v4.not+base64url',
    'v4.',
    `v4.${'a'.repeat(4096)}`,
  ]) {
    await expect(searchArtefacts(core, member, params, undefined, invalid)).rejects.toMatchObject({
      code: 'invalid_input',
    })
  }
  await expect(searchArtefacts(core, member, new URLSearchParams({ sort: 'unknown' }))).rejects.toMatchObject(
    { code: 'invalid_input' },
  )

  await db
    .prepare(`UPDATE artefacts SET title = CASE
    WHEN CAST(substr(slug, -3) AS INTEGER) <= 51 THEN char(9) || ' Alpha ' || char(9)
    WHEN slug = 'item-052' THEN '   ' || char(9)
    ELSE title END`)
    .run()
  const titleParams = new URLSearchParams({ sort: 'title' })
  const firstTitle = await searchArtefacts(core, member, titleParams)
  expect(firstTitle.artefacts.map((item) => item.slug)).toEqual(
    Array.from({ length: 50 }, (_, i) => `item-${String(i + 1).padStart(3, '0')}`),
  )
  expect(firstTitle.artefacts.every((item) => item.title === 'Alpha')).toBe(true)
  if (!firstTitle.nextCursor) throw new Error('Expected title cursor')
  // The continuation retains the prior sort position when its anchor moves.
  await db.prepare("UPDATE artefacts SET title = '0' WHERE slug = 'item-050'").run()
  const secondTitle = await searchArtefacts(core, member, titleParams, undefined, firstTitle.nextCursor)
  expect(secondTitle.artefacts.slice(0, 2).map(({ slug, title }) => [slug, title])).toEqual([
    ['item-051', 'Alpha'],
    ['item-052', 'item-052'],
  ])
  const [version, encoded] = firstTitle.nextCursor.split('.')
  const sealed = base64url.decode(encoded)
  expect(new TextDecoder().decode(sealed)).not.toContain('alpha')
  const tampered = `${version}.${encoded[0] === 'A' ? 'B' : 'A'}${encoded.slice(1)}`
  for (const [filters, token] of [
    [titleParams, tampered],
    [titleParams, `${firstTitle.nextCursor}=`],
    [new URLSearchParams({ sort: 'title', q: 'other' }), firstTitle.nextCursor],
    [new URLSearchParams({ sort: 'title', tag: 'other' }), firstTitle.nextCursor],
  ] as const) {
    await expect(searchArtefacts(core, member, filters, undefined, token)).rejects.toMatchObject({
      code: 'invalid_input',
    })
  }
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 121 UNION ALL SELECT n + 1 FROM numbers WHERE n < 160)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('item-%03d', n),
      'Zulu', 'public', 1, ?, 1, 1 FROM numbers`)
    .bind(member.id)
    .run()
  if (!secondTitle.nextCursor) throw new Error('Expected second title cursor')
  const thirdTitle = await searchArtefacts(core, member, titleParams, undefined, secondTitle.nextCursor)
  expect(thirdTitle.changed).toBe(false)
  expect(thirdTitle.artefacts).toHaveLength(50)
  if (!thirdTitle.nextCursor) throw new Error('Expected third title cursor')
  await mockProvider().signedIn(runtime(), 'catalogue-owner')
  const other = await db
    .prepare('SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?')
    .bind('catalogue-owner@example.test')
    .first<Member>()
  if (!other) throw new Error('Expected authenticated owner')
  await expect(
    searchArtefacts(core, other, titleParams, undefined, firstTitle.nextCursor),
  ).rejects.toMatchObject({ code: 'invalid_input' })
  await db
    .prepare(`UPDATE artefacts SET visibility = 'private', internal_access = 'none',
    owner_id = (SELECT id FROM members WHERE email = ?) WHERE slug = 'item-001'`)
    .bind('catalogue-owner@example.test')
    .run()
  const beforeRoleChange = await searchArtefacts(core, member, titleParams)
  expect(beforeRoleChange.artefacts.map((item) => item.slug)).toContain('item-001')
  if (!beforeRoleChange.nextCursor) throw new Error('Expected role-bound cursor')
  await db.prepare("UPDATE members SET role = 'publisher' WHERE id = ?").bind(member.id).run()
  // Deliberately pass the stale admin object: current authority comes from the database.
  const changed = await searchArtefacts(core, member, titleParams, undefined, beforeRoleChange.nextCursor)
  expect(changed.changed).toBe(true)
  expect(changed.artefacts).toEqual([])
  const restartedForCurrentRole = await searchArtefacts(core, member, titleParams)
  expect(restartedForCurrentRole.artefacts.map((item) => item.slug)).not.toContain('item-001')
})
