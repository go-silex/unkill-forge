import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { manageHandoff } from '../src/manage/handoff'
import { manageUi } from '../src/manage/ui'
import { read as readHost } from '../src/read'
import { roomSessionMarker } from '../src/reading-room/room-marker'
import { db } from './actor-projection-helpers'
import { attached, contextualDocument } from './contextual-documents'
import { contextual, type Facts, type Sent } from './contextual-operation-harness'
import {
  audits,
  mcp,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import {
  Browser,
  formValue,
  location,
  manage,
  navigation,
  read,
  setupStorage,
  runtime as standalone,
} from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

// The rules by context through every real channel of contract version 2: Manage, the reading room, the
// read origin, and MCP with a personal API token (the API) or an OAuth connection.
setupStorage()
setupOidc()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
const partners = { reference: 'grp-partners', affiliation: 'external', access: 'reader' } as const
const receiving = { receive_internal: true }

// One application whose answer the test changes between operations.
function installed() {
  const state: { facts: Partial<Facts>; down: boolean } = { facts: {}, down: false }
  const administration = { global: false, scopes: [] }
  const empty = { status: 'active', affiliation: 'internal', administration, groups: [], contexts: [] }
  const { target, sent } = contextual(({ body }: Sent) =>
    state.down ? { status: 503, body: {} } : { body: { ...body, facts: { ...empty, ...state.facts } } },
  )
  return { target, sent, state }
}
async function connection() {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'user-2001')
  return (await tokens(await (await authorize(send, person, false)).exchange())).access_token
}
const bearers = { 'API token': () => token('user-2001'), OAuth: connection }
const files = [{ path: 'index.html', content: '<p>One</p>' }]
const lastAudit = async () => {
  const { operation, outcome, context, directory } = (await audits()).at(-1)?.detail ?? {}
  return [operation, outcome, context, directory]
}

describe.each(Object.entries(bearers))('MCP with %s', (_, connect) => {
  async function client() {
    const bearer = await connect()
    const app = installed()
    const call = async (name: string, args: object = {}) =>
      toolResult(await mcp(bearer, name, args, 'tools/call', app.target))
    const answer = async (name: string, args: object = {}) => {
      const { isError, value } = await call(name, args)
      return isError ? value.error : value
    }
    return { ...app, bearer, call, answer }
  }

  it('gives a member the role of each document’s own context, in one lookup per call', async () => {
    await contextualDocument({ slug: 'in-a', context: a, owner: 'someone', internalAccess: 'manager' })
    await contextualDocument({ slug: 'in-b', context: b, owner: 'someone', internalAccess: 'reader' })
    await contextualDocument({ slug: 'by-group', context: b, owner: 'someone', grants: [team] })
    const { state, sent, answer } = await client()
    const seen = async (facts: Partial<Facts>) => {
      state.facts = facts
      const listed = (await answer('list_artefacts')).artefacts as { slug: string; access: string }[]
      const ranks: Record<string, string> = {}
      for (const slug of ['in-a', 'in-b', 'by-group'])
        ranks[slug] = (await answer('get_artefact', { slug })).access ?? 'none'
      const rows = Object.fromEntries(listed.map(({ slug, access }) => [slug, access]))
      for (const [slug, access] of Object.entries(ranks)) expect(rows[slug] ?? 'none').toBe(access)
      return Object.values(ranks)
    }
    expect(await seen({ contexts: [attached(a, receiving), attached(b, { create: true })] })).toEqual([
      'manager',
      'none',
      'none',
    ])
    // A revoked while B stays active, with a grant that depends on neither.
    expect(await seen({ contexts: [attached(b, receiving)], groups: ['grp-team'] })).toEqual([
      'none',
      'reader',
      'reader',
    ])
    expect(await seen({ contexts: [attached(a, receiving), attached(b, receiving)] })).toEqual([
      'manager',
      'reader',
      'none',
    ])
    expect(await seen({ administration: { global: false, scopes: [a, b] } })).toEqual([
      'none',
      'none',
      'none',
    ])
    expect(sent).toHaveLength(16)
    expect(sent.every(({ path }) => path.endsWith('/actor'))).toBe(true)
    // The entry names the context of a document even when the actor may not know it exists.
    expect(await lastAudit()).toEqual(['mcp.get_artefact', 'denied', b, null])
    await answer('list_artefacts')
    expect(await lastAudit()).toEqual(['mcp.list_artefacts', 'allowed', null, null])
  })

  it('creates, revises and edits in the one stored context, until the owner is detached', async () => {
    const { state, call, answer } = await client()
    state.facts = { contexts: [attached(a, { create: true }), attached(b, { create: true })] }
    expect(await answer('publish', { slug: 'doc', files, context: a })).toMatchObject({
      revision: 1,
      context: a,
    })
    // The power to create is not needed to revise, and no context is asked for again.
    state.facts = { contexts: [attached(a), attached(b, { create: true })] }
    const more = { slug: 'doc', mode: 'merge', files: [{ path: 'more.txt', content: 'more' }] }
    expect(await answer('publish', { ...more, expectedRevision: 1 })).toMatchObject({
      revision: 2,
      context: a,
    })
    expect((await call('publish', { ...more, context: b })).value.reason).toBe('context_change_refused')
    expect(await lastAudit()).toEqual(['mcp.publish', 'denied', a, null])
    expect(await answer('publish', { slug: 'doc', files })).toBe('conflict')
    expect(
      await answer('edit_file', {
        slug: 'doc',
        path: 'index.html',
        oldText: 'One',
        newText: 'Two',
        expectedRevision: 2,
      }),
    ).toMatchObject({ revision: 3 })
    expect((await answer('read_file', { slug: 'doc', path: 'index.html' })).text).toBe('<p>Two</p>')
    expect((await answer('read_file', { slug: 'doc', path: 'more.txt' })).text).toBe('more')
    expect(await answer('restore_revision', { slug: 'doc', revision: 1 })).toEqual({ revision: 4 })
    const { id } = await answer('add_comment', { slug: 'doc', body: 'Mine' })
    const { uploadId } = (
      await answer('create_uploads', {
        slug: 'doc',
        files: [{ path: 'x.txt', size: 1, sha256: '1'.repeat(64) }],
      })
    ).files[0]
    expect(uploadId).toBeDefined()

    const attempts: [string, object][] = [
      ['get_artefact', { slug: 'doc' }],
      ['read_file', { slug: 'doc', path: 'index.html' }],
      ['list_revisions', { slug: 'doc' }],
      ['list_comments', { slug: 'doc' }],
      ['publish', { ...more, expectedRevision: 4 }],
      ['create_uploads', { slug: 'doc', files: [{ path: 'y.txt', size: 1, sha256: '2'.repeat(64) }] }],
      ['edit_file', { slug: 'doc', path: 'index.html', oldText: 'One', newText: 'X', expectedRevision: 4 }],
      ['restore_revision', { slug: 'doc', revision: 1 }],
      ['reply_comment', { slug: 'doc', id, body: 'Again' }],
      ['set_artefact_title', { slug: 'doc', id: crypto.randomUUID(), title: 'Taken', expectedUpdatedAt: 1 }],
      ['set_artefact_tags', { slug: 'doc', tags: ['x'] }],
      ['set_artefact_archived', { slug: 'doc', archived: true }],
      ['rename_artefact', { slug: 'doc', newSlug: 'taken' }],
      ['set_audience', { slug: 'doc', internalAccess: 'none' }],
      ['delete_artefact', { slug: 'doc' }],
    ]
    const head = () => db.prepare('SELECT * FROM artefacts').first()
    const before = await head()
    state.facts = { contexts: [attached(b, { create: true, ...receiving })] }
    for (const [name, args] of attempts) {
      const refused = await call(name, args)
      expect([name, refused.isError]).toEqual([name, true])
      expect(JSON.stringify(refused.value), name).not.toMatch(/ctx-unit-a|currentRevision|One/)
      // The same answer as for a slug that nothing holds.
      if (name.startsWith('get') || name.startsWith('list') || name.startsWith('read'))
        expect(refused.value).toEqual((await call(name, { ...args, slug: 'missing' })).value)
    }
    // An outage is no detachment: it says so, and changes nothing either.
    state.down = true
    for (const [name, args] of attempts)
      expect([name, await answer(name, args)]).toEqual([name, 'unavailable'])
    expect(await head()).toEqual(before)
    // Attached again, still the recorded owner.
    state.down = false
    state.facts = { contexts: [attached(a)] }
    expect(await answer('get_artefact', { slug: 'doc' })).toMatchObject({ access: 'manager', revision: 4 })
  }, 20_000)

  it('offers only what version 2 decides, and lowers an audience without a directory exchange', async () => {
    await contextualDocument({
      slug: 'doc',
      context: a,
      owner: 'user-2001',
      internalAccess: 'editor',
      grants: [team],
    })
    const { state, sent, bearer, target, answer } = await client()
    const { result } = await (await mcp(bearer, '', {}, 'tools/list', target)).json<{
      result: { tools: { name: string }[] }
    }>()
    const names = result.tools.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(expect.arrayContaining(['publish', 'get_artefact', 'edit_file', 'set_audience']))
    expect(names).toContain('create_share_link')
    expect(names).toContain('list_groups')
    const every = { create: true, target_internal: true, open_identified: true, open_anonymous: true }
    // Every power, in another context.
    state.facts = { contexts: [attached(a), attached(b, every)] }
    const { audience } = await answer('get_artefact', { slug: 'doc' })
    expect(audience).toEqual({ internalAccess: 'editor', hasGroups: true })
    expect(await answer('set_audience', { slug: 'doc', internalAccess: 'manager' })).toBe('forbidden')
    expect(await answer('set_visibility', { slug: 'doc', visibility: 'public' })).toBe('forbidden')
    expect(await answer('set_audience', { slug: 'doc', internalAccess: 'none' })).toEqual({
      visibility: 'private',
      internalAccess: 'none',
    })
    expect((await answer('list_artefacts', { group: 'grp-team' })).artefacts).toEqual([])
    expect(sent.every(({ path }) => path.endsWith('/actor'))).toBe(true)
    // An existing link is revoked by its own ID, in the context of its document.
    const link = crypto.randomUUID()
    await db
      .prepare(
        `INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at)
         SELECT ?1, id, 'hash', 'sealed', created_by, 1 FROM artefacts`,
      )
      .bind(link)
      .run()
    expect(await answer('revoke_share_link', { id: link })).not.toBe('not_found')
    expect(await lastAudit()).toEqual(['mcp.revoke_share_link', 'allowed', a, null])
    state.facts = { groups: ['grp-team'] }
    expect((await answer('get_artefact', { slug: 'doc' })).access).toBe('reader')
  })

  it('lets an external Reader take part in shared threads and nothing else', async () => {
    await contextualDocument({
      slug: 'doc',
      context: a,
      owner: 'user-9',
      internalAccess: 'manager',
      grants: [partners],
    })
    const { state, answer } = await client()
    state.facts = { affiliation: 'external', groups: ['grp-partners'], contexts: [attached(a)] }
    const detail = await answer('get_artefact', { slug: 'doc' })
    expect(detail).toMatchObject({ access: 'reader' })
    for (const hidden of ['hasNotes', 'audience', 'shareLinks']) expect(detail).not.toHaveProperty(hidden)
    expect(await answer('get_notes', { slug: 'doc' })).toBe('forbidden')
    expect(await answer('add_comment', { slug: 'doc', body: 'No', scope: 'internal' })).toBe('forbidden')
    expect(await answer('add_comment', { slug: 'doc', body: 'Yes' })).toHaveProperty('id')
    expect(await answer('publish', { slug: 'doc', mode: 'merge', files })).toBe('forbidden')
  })
})

describe('Manage and the reading room', () => {
  const shown = async (response: Response) => ({ status: response.status, html: await response.text() })

  it('decide the catalogue, the detail, the room and its comments alike', async () => {
    await contextualDocument({ slug: 'in-a', context: a, owner: 'someone', internalAccess: 'editor' })
    await contextualDocument({ slug: 'in-b', context: b, owner: 'someone', internalAccess: 'reader' })
    const { target, sent, state } = installed()
    const session = await signedIn('ada', 'user-ada')
    const comment = (slug: string) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: manage },
      body: JSON.stringify({ action: 'add', body: `About ${slug}`, scope: 'internal' }),
    })
    for (const [held, open, closed] of [
      [a, 'in-a', 'in-b'],
      [b, 'in-b', 'in-a'],
    ]) {
      state.facts = {
        contexts: [a, b].map((ref) => attached(ref, { create: true, receive_internal: ref === held })),
      }
      const calls = sent.length
      const { html } = await shown(await visit(session, '/artefacts', {}, target))
      expect(html).toContain(`/artefacts/${open}`)
      expect(html).not.toContain(closed)
      expect(sent).toHaveLength(calls + 1)
      for (const path of [
        `/artefacts/${open}`,
        `/view/${open}?${roomSessionMarker}=1`,
        `/view/${open}/comments`,
      ])
        expect([path, (await visit(session, path, {}, target)).status]).toEqual([path, 200])
      for (const path of [
        `/artefacts/${closed}`,
        `/view/${closed}?${roomSessionMarker}=1`,
        `/view/${closed}/comments`,
      ])
        expect([path, (await visit(session, path, {}, target)).status]).toEqual([path, 404])
      expect((await visit(session, `/view/${open}/comments`, comment(open), target)).status).toBe(200)
      expect((await visit(session, `/view/${closed}/comments`, comment(closed), target)).status).toBe(404)
      expect(await lastAudit()).toMatchObject([expect.any(String), 'denied', held === a ? b : a, null])
    }
    expect(sent.every(({ path }) => path.endsWith('/actor'))).toBe(true)
    state.down = true
    expect((await visit(session, '/artefacts', {}, target)).status).toBe(503)
  })

  it('offer a Manager only the controls that version 2 decides', async () => {
    const id = await contextualDocument({ slug: 'doc', context: a, owner: 'user-ada', grants: [team] })
    const { target, state } = installed()
    const session = await signedIn('ada', 'user-ada')
    state.facts = { contexts: [attached(a)], groups: ['grp-team'] }
    const { status, html } = await shown(await visit(session, '/artefacts/doc', {}, target))
    expect(status).toBe(200)
    expect(html).toContain('value="rename"')
    expect(html).toContain(`href="/groups?artefact=doc&amp;artefactId=${id}"`)
    // Without a power, no link to create; no read names a group.
    for (const absent of ['create-share', 'delegated-access', 'grp-team']) expect(html).not.toContain(absent)
    // Transfer is decided (contextual-transfer.test.ts).
    expect(html).toContain('/artefacts/doc/owner')
    const catalogue = await shown(await visit(session, '/artefacts', {}, target))
    expect(catalogue.html).not.toContain('formaction="/groups"')
    const account = await shown(await visit(session, '/account', {}, target))
    expect(account.status).toBe(200)
    expect(account.html).not.toContain('<dt>External sharing</dt>')
    const share = new URLSearchParams({ action: 'create-share', artefactId: id, label: '', key: '' })
    for (const [path, init] of [
      ['/groups', {}],
      ['/artefacts/doc', { method: 'POST', body: share }],
    ] as const)
      expect([path, (await visit(session, path, init, target)).status].join(' ')).toMatch(/ 40[34]$/)
    expect(await db.prepare('SELECT count(*) AS n FROM share_links').first('n')).toBe(0)
    const tags = new URLSearchParams({ action: 'tags', artefactId: id, tags: 'kept' })
    expect((await visit(session, '/artefacts/doc', { method: 'POST', body: tags }, target)).status).toBe(303)
    expect(await db.prepare('SELECT tag FROM artefact_tags').first('tag')).toBe('kept')
    // A favourite names its document by ID, so its entry names the context as well.
    const save = new URLSearchParams({ save: id })
    expect((await visit(session, '/artefacts', { method: 'POST', body: save }, target)).status).toBe(303)
    expect(await lastAudit()).toEqual(['manage.favourite', 'allowed', a, null])
    // A form lowers the audience as MCP does. It raises nothing without the power, and changes no group
    // while the application does not describe them.
    const access = (fields: Record<string, string>) => {
      const body = new URLSearchParams({
        action: 'access',
        artefactId: id,
        presentation: 'none',
        visibility: '',
        ...fields,
      })
      return visit(session, '/artefacts/doc', { method: 'POST', body }, target)
    }
    const internal = () => db.prepare('SELECT internal_access FROM artefacts').first('internal_access')
    await db.prepare("UPDATE artefacts SET internal_access = 'editor'").run()
    expect((await access({ internalAccess: 'manager' })).status).toBe(403)
    expect((await lastAudit())[1]).toBe('denied')
    expect((await access({ internalAccess: 'none', removeHidden: 'all' })).status).toBe(503)
    expect(await internal()).toBe('editor')
    expect((await access({ internalAccess: 'none' })).status).toBe(303)
    expect(await internal()).toBe('none')
    expect(await db.prepare('SELECT count(*) AS n FROM artefact_grants').first('n')).toBe(1)
    // Detached, the same form is about a document that does not exist.
    state.facts = { contexts: [attached(b)] }
    expect((await visit(session, '/artefacts/doc', { method: 'POST', body: tags }, target)).status).toBe(404)
  })
})

describe('the read origin', () => {
  it('keeps an opening for its own revision only, and serves public documents without an identity', async () => {
    const { target, sent, state } = installed()
    const bearer = await token('user-9')
    const publish = async (args: object) =>
      expect((await toolResult(await mcp(bearer, 'publish', args, 'tools/call', target))).isError).toBe(false)
    const open = { create: true, target_internal: true, open_anonymous: true }
    state.facts = { contexts: [attached(a, open)] }
    const content = (text: string) => [
      { path: 'index.html', content: `<p>${text}</p>` },
      { path: 'style.css', content: text },
    ]
    await publish({ slug: 'doc', files: content('r1'), audience: { internalAccess: 'reader' } })
    await publish({ slug: 'open', files: content('public'), audience: { visibility: 'public' } })

    const send = async (path: string | URL, init?: RequestInit) => {
      const request = new Request(new URL(path, manage), { redirect: 'manual', ...init })
      const url = new URL(request.url)
      if (url.origin === manage)
        return url.pathname === '/auth/handoff'
          ? manageHandoff(request, url, target)
          : manageUi.request(request, undefined, target)
      const ctx = createExecutionContext()
      const response = await readHost(request, url, target, ctx)
      await waitOnExecutionContext(ctx)
      return response
    }
    // Anonymous: the public document, never the others, and no way to comment.
    const before = sent.length
    const visitor = new Browser(send)
    const public_ = await visitor.request(new URL('/a/open/', read), { headers: navigation })
    expect([public_.status, await public_.text()]).toEqual([200, expect.stringContaining('public')])
    expect((await visitor.request(new URL('/a/doc/', read), { headers: navigation })).status).toBe(302)
    const post = { method: 'POST', headers: { 'content-type': 'application/json', origin: manage } }
    const anonymous = await send('/view/open/comments', { ...post, body: '{"action":"add","body":"No"}' })
    expect(anonymous.status).not.toBe(200)
    expect(await db.prepare('SELECT count(*) AS n FROM comments').first('n')).toBe(0)
    expect(sent).toHaveLength(before)

    // The implicit audience of A, through the browser-bound sign-in.
    state.facts = { contexts: [attached(a, receiving)] }
    const { cookie } = await signedIn('ada', 'user-ada')
    const reader = new Browser(send)
    const handoff = location(await reader.request(new URL('/a/doc/', read), { headers: navigation }))
    const form = await (await send(handoff, { headers: { ...navigation, cookie } })).text()
    const fields = Object.fromEntries(
      ['code', 'state', 'nonce', 'return'].map((n) => [n, formValue(form, n)]),
    )
    expect((await reader.post(`${read}/_forge/session`, fields, read)).status).toBe(303)
    const load = async (path: string | URL, headers: HeadersInit = navigation) => {
      let url = new URL(path, read)
      let response = await reader.request(url, { headers })
      while (response.status === 302) {
        url = new URL(response.headers.get('location') ?? '', url)
        response = await reader.request(url, { headers })
      }
      return { url, status: response.status, text: await response.text() }
    }
    const page = await load('/a/doc/')
    expect(page).toMatchObject({ status: 200, text: '<p>r1</p>' })
    expect(await lastAudit()).toEqual(['read.open', 'allowed', a, null])

    // The context stops receiving: the page finishes its revision, and nothing opens again.
    state.facts = { contexts: [attached(a, open)] }
    const style = new URL('style.css', page.url)
    const resource = {
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Dest': 'style',
      'Sec-Fetch-Site': 'same-origin',
    }
    const calls = sent.length
    expect(await load(style, { ...resource, Referer: page.url.href })).toMatchObject({
      status: 200,
      text: 'r1',
    })
    expect(sent).toHaveLength(calls)
    expect((await load('/a/doc/')).status).toBe(404)
    expect((await load(page.url)).status).toBe(404)
    expect(await lastAudit()).toEqual(['read.open', 'denied', a, null])
  }, 20_000)
})
