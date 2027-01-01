import { env } from 'cloudflare:test'
import { expect, vi } from 'vitest'
import atlas from '../../examples/themes/atlas/theme.css?raw'
import press from '../../examples/themes/press/theme.css?raw'
import relay from '../../examples/themes/relay/theme.css?raw'
import { apiAccess, forgeTools } from '../audience-fixtures'
import { createGroup, groupChange } from '../groups-helpers'
import { admin, Browser, type Handle, listedId, manage, provider, read, runtime } from '../http'
import { mockProvider } from '../oidc'
import { delegatedJourney } from './delegated-journey'
import { internal, publications } from './demo-content'
import horizonsHtml from './horizons.html?raw'
import horizonsImage from './horizons.jpg?inline'
import type { DelegatedSample, Identity } from './protocol'
import { type Agent, type Command, longTitle, type Mode } from './protocol'
import terrainImage from './terrain.jpg?inline'

const referenceTheme = (css: string) => ({
  fetch(request: Request) {
    if (new URL(request.url).pathname !== '/theme.css') return new Response(null, { status: 404 })
    return new Response(css, { headers: { 'content-type': 'text/css' } })
  },
})

const image = (content: string) => ({
  path: 'og.jpg',
  content: content.replace(/^data:image\/jpeg;base64,/, ''),
  encoding: 'base64' as const,
})

export async function scenario() {
  const common = { FORGE_NAME: 'Forge', MAX_INLINE_BYTES: '500000' }
  const directoryToken = 'a'.repeat(32)
  const delegated = delegatedJourney()
  const folders = {
    CATALOGUE_FACETS: JSON.stringify([
      { prefix: 'client-', label: { en: 'Clients', fr: 'Clients' }, folders: true },
      { prefix: 'type-', label: { en: 'Type', fr: 'Type' } },
    ]),
  }
  const transports: Record<Mode, Handle> = {
    delegated: delegated.send,
    // Restricted external sharing without a designated group, until the `sharing` sample names one.
    sharing: runtime({ ...common, EXTERNAL_SHARING: JSON.stringify({ restricted: true }) }),
    bindings: runtime({
      ...common,
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, directorySync: true }]),
      DIRECTORY_TEAM_TOKEN: directoryToken,
    }),
    default: runtime({ ...common, PUBLIC_INDEX: 'true' }),
    facets: runtime({
      ...common,
      PUBLIC_INDEX: 'true',
      CATALOGUE_FACETS: JSON.stringify([
        { prefix: 'client-', label: { en: 'Client', fr: 'Client' } },
        { prefix: 'type-', label: { en: 'Type', fr: 'Type' } },
      ]),
    }),
    folders: runtime({ ...common, ...folders }),
    off: runtime({ ...common, PUBLIC_INDEX: 'false' }),
    themed: runtime({
      ...common,
      PUBLIC_INDEX: 'true',
      THEME: referenceTheme(
        ':root{--forge-page:linear-gradient(#fdfcf9,#eee);--forge-font-sans:monospace;--forge-text-title:29px}.forge-content{padding:13px}.forge-room__panel{border-inline-start:5px solid red}',
      ),
    }),
    atlas: runtime({ ...common, PUBLIC_INDEX: 'true', THEME: referenceTheme(atlas) }),
    press: runtime({ ...common, PUBLIC_INDEX: 'true', THEME: referenceTheme(press) }),
    relay: runtime({ ...common, PUBLIC_INDEX: 'true', THEME: referenceTheme(relay) }),
    'atlas-folders': runtime({ ...common, ...folders, THEME: referenceTheme(atlas) }),
    'press-folders': runtime({ ...common, ...folders, THEME: referenceTheme(press) }),
    'relay-folders': runtime({ ...common, ...folders, THEME: referenceTheme(relay) }),
  }
  let mode: Mode = 'default'
  const send: Handle = (path, init) => transports[mode](path, init)
  const start = Date.UTC(2026, 0, 15, 12)
  vi.setSystemTime(start)
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, { userinfo: { name: 'Léa Martin' } })
  let visitor = new Browser(send)
  const people = new Map<Identity, { member: Browser; visitor: Browser }>([
    ['admin', { member: owner, visitor }],
  ])
  let member = owner

  async function seed(sample: Extract<Command, { op: 'seed' }>['sample']) {
    if (sample.startsWith('delegated-')) {
      mode = 'delegated'
      return delegated.seed(sample as DelegatedSample)
    }
    if (sample === 'bindings') {
      mode = 'bindings'
      await createGroup(owner, 'manual-team', 'Manual team', 'internal')
      const externalId = encodeURIComponent('directory\nteam')
      const response = await send(`/api/directory/team/groups/unit/${externalId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${directoryToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Directory team', affiliation: 'internal' }),
      })
      expect(response.status).toBe(201)
      return
    }
    const title = sample === 'long-title' ? longTitle : 'Horizons 2027'
    const call = forgeTools(send, await apiAccess(owner))
    let tick = 0
    async function publish(
      slug: string,
      title: string,
      tag: string,
      files: { path: string; content: string; encoding?: 'base64' }[],
      expectedRevision = 0,
    ) {
      vi.setSystemTime(start + ++tick * 1000)
      expect(
        await call('publish', {
          slug,
          title,
          tags: [tag],
          mode: 'replace',
          expectedRevision,
          audience: { internalAccess: 'reader' },
          files,
        }),
      ).toMatchObject({ revision: expectedRevision + 1, url: `${read}/a/${slug}/` })
    }
    async function makePublic(slug: string) {
      expect(await call('set_visibility', { slug, visibility: 'public' })).toEqual({ visibility: 'public' })
    }

    async function review(slug: string, body: string) {
      const comment = await call('add_comment', { slug, scope: 'internal', body })
      expect(comment).toMatchObject({ scope: 'internal', revision: 2 })
      // D1 timestamps comments with unixepoch(), independently of the Worker clock.
      const { DB } = env as typeof env & { DB: D1Database }
      await DB.prepare('UPDATE comments SET created_at = ? WHERE id = ?')
        .bind(start + 60_000, comment.id)
        .run()
      vi.setSystemTime(start + 120_000)
    }

    if (sample === 'sharing') {
      const { groupId } = await createGroup(owner, 'sharing', 'External sharing', 'internal')
      transports.sharing = runtime({
        ...common,
        EXTERNAL_SHARING: JSON.stringify({ restricted: true, group: groupId }),
      })
      return publish('plan', 'Plan', 'strategy', [
        { path: 'index.html', content: '<!doctype html><h1>Plan</h1>' },
      ])
    }
    if (sample === 'roles') {
      const partners = await createGroup(owner, 'partners', 'Partner team')
      await firstUse('reader')
      await groupChange(owner, partners, 'add-member', {
        memberId: await listedId(owner, '/admin/members', 'reader@example.test'),
      })
      await firstUse('publisher')
      const publishing = forgeTools(send, await apiAccess(member))
      for (const [slug, title, client] of [
        ['beta-brief', 'Beta brief', 'client-beta'],
        ['acme-plan', 'Acme plan', 'client-acme'],
      ] as const) {
        vi.setSystemTime(start + ++tick * 1000)
        expect(
          await publishing('publish', {
            slug,
            title,
            tags: [client, 'type-brief'],
            mode: 'replace',
            expectedRevision: 0,
            audience: { internalAccess: 'reader', groups: [{ group: 'partners', access: 'reader' }] },
            files: [
              {
                path: 'index.html',
                content: `<!doctype html><html lang="en"><title>${title}</title><h1>${title}</h1></html>`,
              },
              image(client === 'client-acme' ? horizonsImage : terrainImage),
            ],
          }),
        ).toMatchObject({ revision: 1 })
      }
      return
    }
    if (sample === 'facets' || sample === 'paginated') {
      await createGroup(owner, 'review-team', 'Review team', 'internal')
      for (const [slug, title, tags, granted] of [
        ['acme-brief', 'Acme brief', ['client-acme', 'type-brief', 'legacy'], true],
        ['acme-report', 'Acme report', ['client-acme', 'type-report'], false],
        ['beta-brief', 'Beta brief', ['client-beta', 'type-brief'], false],
      ] as const) {
        vi.setSystemTime(start + ++tick * 1000)
        expect(
          await call('publish', {
            slug,
            title,
            tags,
            mode: 'replace',
            expectedRevision: 0,
            audience: {
              internalAccess: 'reader',
              groups: granted ? [{ group: 'review-team', access: 'reader' }] : [],
            },
            files: [{ path: 'index.html', content: `<!doctype html><h1>${title}</h1>` }],
          }),
        ).toMatchObject({ revision: 1 })
      }
      if (sample === 'paginated') {
        const { DB } = env as typeof env & { DB: D1Database }
        await DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50)
          INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
          SELECT printf('10000000-0000-4000-8000-%012d', i), printf('item-%03d', i), 'Weekly report',
            visibility, current_revision, created_by, created_at, updated_at+i FROM artefacts, n WHERE slug='acme-report'`).run()
        await DB.batch([
          DB.prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, entry_path)
            SELECT copy.id, r.number, r.created_by, r.created_at, r.entry_path
            FROM revisions r JOIN artefacts a ON a.id = r.artefact_id AND a.slug = 'acme-report'
            JOIN artefacts copy ON copy.slug LIKE 'item-%'`),
          DB.prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
            SELECT copy.id, f.revision, f.path, f.sha256, f.size, f.content_type
            FROM files f JOIN artefacts a ON a.id = f.artefact_id AND a.slug = 'acme-report'
            JOIN artefacts copy ON copy.slug LIKE 'item-%'`),
        ])
      }
      return
    }

    if (sample === 'demo' || sample === 'showcase') {
      await publish(internal.slug, internal.title, internal.tag, [
        { path: 'index.html', content: internal.html },
      ])
      for (const { slug, title, tag, html, cover } of publications) {
        const versioned = slug === 'after-dusk'
        if (versioned) {
          await publish(slug, title, tag, [
            {
              path: 'index.html',
              content: '<!doctype html><h1>After dusk</h1><p>Walk outline: sky, water and shore.</p>',
            },
          ])
        }
        await publish(
          slug,
          title,
          tag,
          [{ path: 'index.html', content: html }, image(cover)],
          versioned ? 1 : 0,
        )
        await makePublic(slug)
      }
      await review('after-dusk', 'Keep the last stop in the walk. It gives the group time to compare notes.')
      // Retain the restricted item and review as negative controls. Neither origin
      // carries a signed-in browser when the gallery is opened as a showcase.
      if (sample === 'showcase') {
        member = new Browser(send)
        expect((await visitor.request(`${read}/a/${internal.slug}/`)).status).toBe(401)
        expect((await visitor.request(`${read}/_forge/preview/${internal.slug}`)).status).toBe(404)
      }
      return
    }

    await publish('field-notes', 'Field notes', 'notes', [
      {
        path: 'index.html',
        content: '<!doctype html><html lang="en"><title>Field notes</title><h1>Field notes</h1></html>',
      },
    ])
    await makePublic('field-notes')
    await publish('terrain', 'Carnet de terrain', 'research', [
      {
        path: 'index.html',
        content:
          '<!doctype html><html lang="fr"><head><title>Carnet de terrain</title><meta property="og:image" content="og.jpg"></head><body><h1>Carnet de terrain</h1></body></html>',
      },
      image(terrainImage),
    ])
    await makePublic('terrain')
    await publish('rapport-t3', 'Rapport trimestriel', 'finance', [
      {
        path: 'index.html',
        content:
          '<!doctype html><html lang="fr"><title>Rapport trimestriel</title><h1>Rapport trimestriel</h1></html>',
      },
    ])
    const horizonsFiles = [{ path: 'index.html', content: horizonsHtml }, image(horizonsImage)]
    await publish('horizons-2027', title, 'strategy', [{ path: 'index.html', content: '<h1>Draft</h1>' }])
    await makePublic('horizons-2027')
    await publish('horizons-2027', title, 'strategy', horizonsFiles, 1)
    await review('horizons-2027', 'The new opening works well.')
  }

  // Each person keeps their own browser on both origins.
  async function firstUse(identity: Identity) {
    if (!people.has(identity)) {
      people.set(identity, { member: await idp.signedIn(send, identity), visitor: new Browser(send) })
      if (identity === 'reader') {
        const id = await listedId(owner, '/admin/members', 'reader@example.test')
        const response = await owner.post('/admin/members', {
          action: 'affiliation',
          id,
          affiliation: 'external',
        })
        expect(response.status).toBe(303)
      }
    }
    ;({ member, visitor } = people.get(identity) as { member: Browser; visitor: Browser })
  }

  async function confirmFirstPublish() {
    const publisher = people.get('publisher')?.member
    if (!publisher || member !== publisher) throw new Error('First publication requires the publisher')
    const call = forgeTools(send, await apiAccess(publisher))
    expect(
      await call('publish', {
        slug: 'hello',
        mode: 'replace',
        expectedRevision: 0,
        files: [{ path: 'index.html', content: '<!doctype html><h1>Hello Forge</h1>' }],
      }),
    ).toMatchObject({ revision: 1, url: `${read}/a/hello/` })
    expect(await call('get_artefact', { slug: 'hello' })).toMatchObject({
      visibility: 'private',
      audience: { internalAccess: 'editor', groups: [] },
      shareLinks: [],
    })
  }

  async function withdraw(slug: string) {
    if (mode === 'delegated') return delegated.withdraw()
    const call = forgeTools(send, await apiAccess(owner))
    expect(await call('set_audience', { slug, internalAccess: 'none' })).toMatchObject({
      internalAccess: 'none',
    })
  }
  // The owner publishes one internal HTML entry, as an agent would through MCP.
  let ownerToken: string | undefined
  async function publish(slug: string, html: string, expectedRevision: number) {
    if (mode === 'delegated') return delegated.publish(expectedRevision)
    ownerToken ??= await apiAccess(owner)
    expect(
      await forgeTools(send, ownerToken)('publish', {
        slug,
        mode: 'replace',
        expectedRevision,
        audience: { internalAccess: 'reader' },
        files: [{ path: 'index.html', content: html }],
      }),
    ).toMatchObject({ revision: expectedRevision + 1, url: `${read}/a/${slug}/` })
  }
  async function tool(name: string, args: object, agent: Agent = 'token'): Promise<unknown> {
    if (mode === 'delegated') return delegated.tool(name, args, agent)
    ownerToken ??= await apiAccess(owner)
    return forgeTools(send, ownerToken)(name, args)
  }

  async function request(selected: Mode, url: URL, init: RequestInit): Promise<Response> {
    if (url.origin !== manage && url.origin !== read)
      throw new Error(`Unexpected visual scenario origin: ${url.origin}`)
    mode = selected
    if (mode === 'delegated') return delegated.send(url, init)
    return (url.origin === manage ? member : visitor).request(url, init)
  }

  return { seed, firstUse, confirmFirstPublish, tool, withdraw, publish, request }
}
