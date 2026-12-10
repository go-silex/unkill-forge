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
  const old = base64url.encode(JSON.stringify(['match', null, 'slug-scan', 'old']))
  const restarted = await searchArtefacts(core, member, params, undefined, old)
  expect(restarted.continued).toBe(false)
  expect(restarted.artefacts[0].slug).toBe('item-001')
  await expect(searchArtefacts(core, member, params, 'public', old)).rejects.toMatchObject({
    code: 'invalid_input',
  })
  await expect(searchArtefacts(core, member, new URLSearchParams({ sort: 'unknown' }))).rejects.toMatchObject(
    { code: 'invalid_input' },
  )
})
