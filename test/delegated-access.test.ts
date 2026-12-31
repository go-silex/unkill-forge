import { describe, expect, it } from 'vitest'
import { artefact, db, grantReference } from './actor-projection-helpers'
import {
  application,
  audits,
  type Call,
  type DirectoryEntry,
  directory,
  groupQueries,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { location, manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const entries: Record<string, DirectoryEntry> = {
  'grp-team': { label: 'Team label' },
  'grp-design': { label: 'Design label' },
  'grp-guests': { label: 'Guest label', affiliation: 'external' },
  'grp-archived': { label: 'Archived label', active: false },
  'grp-board': {},
  'grp-old': { active: false },
}
const manager = { groups: ['grp-team'] }
const hiddenText = /grp-board|grp-old/
const keep = { reference: 'grp-team', access: 'manager' } as const

async function document(slug: string) {
  const id = await artefact({ slug, internal: 'reader' })
  await db.batch([
    db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
        VALUES (?1, 1, 'founder', 1, 'Seed', 'index.html')`)
      .bind(id),
    db
      .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
        VALUES (?1, 1, 'index.html', ?2, 1, 'text/html')`)
      .bind(id, '0'.repeat(64)),
  ])
  return id
}

// A document managed through a visible group, with a visible Reader grant and two hidden grants.
async function shared(slug = 'doc') {
  const id = await document(slug)
  await grantReference(id, 'grp-team', 'manager')
  await grantReference(id, 'grp-design', 'reader')
  await grantReference(id, 'grp-board', 'editor')
  await grantReference(id, 'grp-old', 'reader')
  application.answer = directory(manager, entries)
  return id
}

async function stored(id: string) {
  const { results } = await db
    .prepare(`SELECT delegated_group || ':' || access AS entry FROM artefact_grants WHERE artefact_id = ?
      ORDER BY delegated_group`)
    .bind(id)
    .all<{ entry: string }>()
  const row = await db
    .prepare('SELECT visibility, internal_access AS internal FROM artefacts WHERE id = ?')
    .bind(id)
    .first<{ visibility: string; internal: string }>()
  const { results: changes } = await db
    .prepare("SELECT action FROM audit_log WHERE artefact_id = ? AND action LIKE 'artefact.%' ORDER BY rowid")
    .bind(id)
    .all<{ action: string }>()
  return { ...row, grants: results.map(({ entry }) => entry), changes: changes.map(({ action }) => action) }
}

const outcomes = async () => (await audits()).map(({ detail }) => [detail.operation, detail.outcome])
const call = async (bearer: string, name: string, args: object = {}) =>
  toolResult(await mcp(bearer, name, args))
const read = async (bearer: string, slug = 'doc') => (await call(bearer, 'get_artefact', { slug })).value

function reset() {
  application.calls = []
}
// Runs once, while the first call to `path` is in flight.
function duringFirst(path: 'actor' | 'groups', change: () => Promise<unknown>) {
  application.during = async (current: Call) => {
    if (!current.path.endsWith(path)) return
    application.during = undefined
    await change()
  }
}

describe('delegated audience over MCP', () => {
  it('reads the audience and changes its three parts in one write', async () => {
    const id = await shared()
    const bearer = await token('user-1')
    const before = await read(bearer)
    expect(before).toMatchObject({
      visibility: 'private',
      audience: {
        internalAccess: 'reader',
        groups: [
          { reference: 'grp-design', label: 'Design label', access: 'reader', active: true },
          { reference: 'grp-team', label: 'Team label', access: 'manager', active: true },
        ],
        hiddenGroups: { active: 1, inactive: 1 },
        presentation: expect.stringMatching(/^[\w-]{43}$/),
      },
    })
    expect(JSON.stringify(before)).not.toMatch(hiddenText)
    expect(lookups()).toHaveLength(1)
    expect(groupQueries()).toHaveLength(1)
    reset()

    const changed = await call(bearer, 'set_audience', {
      slug: 'doc',
      visibility: 'public',
      internalAccess: 'none',
      groups: [keep, { reference: 'grp-guests', access: 'reader' }],
      presentation: before.audience.presentation,
    })
    expect(changed).toMatchObject({
      isError: false,
      value: {
        visibility: 'public',
        internalAccess: 'none',
        groups: [{ reference: 'grp-guests', affiliation: 'external' }, { reference: 'grp-team' }],
        hiddenGroups: { active: 1, inactive: 1 },
      },
    })
    expect(JSON.stringify(changed)).not.toMatch(hiddenText)
    expect(lookups()).toHaveLength(1)
    // One description of the union of stored and requested groups.
    expect(groupQueries().map(({ body }) => [...(body.describe ?? [])].sort())).toEqual([
      ['grp-board', 'grp-design', 'grp-guests', 'grp-old', 'grp-team'],
    ])
    expect(await stored(id)).toEqual({
      visibility: 'public',
      internal: 'none',
      grants: ['grp-board:editor', 'grp-guests:reader', 'grp-old:reader', 'grp-team:manager'],
      changes: ['artefact.audience', 'artefact.visibility'],
    })
    expect(await outcomes()).toEqual([
      ['mcp.get_artefact', 'allowed'],
      ['mcp.set_audience', 'allowed'],
    ])
    // Omitting groups preserves every grant, and the returned presentation is usable.
    expect(await call(bearer, 'set_audience', { slug: 'doc', internalAccess: 'reader' })).toMatchObject({
      isError: false,
      value: { hiddenGroups: { active: 1, inactive: 1 }, groups: [{}, {}] },
    })
    expect(
      await call(bearer, 'set_audience', {
        slug: 'doc',
        groups: [keep],
        presentation: changed.value.presentation,
      }),
    ).toMatchObject({ isError: false, value: { groups: [{ reference: 'grp-team' }] } })
  })

  it('refuses a stale, borrowed or missing presentation without writing', async () => {
    const id = await shared()
    await shared('other')
    const bearer = await token('user-1')
    const { presentation } = (await read(bearer)).audience
    const others = [(await read(bearer, 'other')).audience, (await read(await token('user-2'))).audience]
    const before = await stored(id)
    reset()
    const removal = { slug: 'doc', visibility: 'public', groups: [keep] }
    expect(await call(bearer, 'set_audience', removal)).toMatchObject({ value: { error: 'invalid_input' } })
    expect(application.calls).toEqual([])
    for (const borrowed of others)
      expect(
        await call(bearer, 'set_audience', { ...removal, presentation: borrowed.presentation }),
      ).toMatchObject({ isError: true, value: { error: 'conflict' } })
    // A group that was shown is hidden now: its omission must not remove it.
    application.answer = directory(manager, { ...entries, 'grp-design': {} })
    expect(await call(bearer, 'set_audience', { ...removal, presentation })).toMatchObject({
      value: { error: 'conflict' },
    })
    expect(await stored(id)).toEqual(before)
  })

  it('answers alike for a hidden and an unknown reference and keeps the cap over hidden grants', async () => {
    const id = await document('doc')
    await grantReference(id, 'grp-team', 'manager')
    const many: Record<string, DirectoryEntry> = { ...entries, 'grp-new': { label: 'New label' } }
    for (let at = 0; at < 49; at++) {
      await grantReference(id, `grp-secret-${at}`, 'reader')
      many[`grp-secret-${at}`] = {}
    }
    application.answer = directory(manager, many)
    const bearer = await token('user-1')
    const { presentation, hiddenGroups } = (await read(bearer)).audience
    expect(hiddenGroups).toEqual({ active: 49, inactive: 0 })
    const attempt = (reference: string) =>
      call(bearer, 'set_audience', {
        slug: 'doc',
        groups: [keep, { reference, access: 'reader' }],
        presentation,
      })
    const [granted, hidden, unknown] = [
      await attempt('grp-secret-3'),
      await attempt('grp-board'),
      await attempt('grp-nowhere'),
    ]
    expect(granted).toMatchObject({ isError: true, value: { error: 'invalid_input' } })
    expect(hidden).toEqual(granted)
    expect(unknown).toEqual(granted)
    expect(await attempt('grp-new')).toMatchObject({
      isError: true,
      value: { error: 'invalid_input', message: expect.stringContaining('50') },
    })
    reset()
    const groups = Array.from({ length: 51 }, (_, at) => ({ reference: `grp-${at}`, access: 'reader' }))
    expect(await call(bearer, 'set_audience', { slug: 'doc', groups, presentation })).toMatchObject({
      isError: true,
    })
    expect(application.calls).toEqual([])
    expect((await stored(id)).grants).toHaveLength(50)

    // The collective removal makes room for the new group in the same write.
    const replaced = await call(bearer, 'set_audience', {
      slug: 'doc',
      groups: [keep, { reference: 'grp-new', access: 'reader' }],
      removeHiddenGroups: true,
      presentation,
    })
    expect(replaced).toMatchObject({ isError: false, value: { hiddenGroups: { active: 0, inactive: 0 } } })
    expect((await stored(id)).grants).toEqual(['grp-new:reader', 'grp-team:manager'])
  })

  it('writes nothing when anything changes while the change is decided', async () => {
    const id = await shared()
    const bearer = await token('user-1')
    const { presentation } = (await read(bearer)).audience
    const change = { slug: 'doc', visibility: 'public', groups: [keep], presentation }
    const before = await stored(id)

    duringFirst('groups', () => grantReference(id, 'grp-guests', 'reader'))
    expect(await call(bearer, 'set_audience', change)).toMatchObject({ value: { error: 'conflict' } })
    await db.prepare("DELETE FROM artefact_grants WHERE delegated_group = 'grp-guests'").run()

    let replacement = ''
    duringFirst('actor', async () => {
      await db.prepare("UPDATE artefacts SET slug = 'moved' WHERE id = ?").bind(id).run()
      replacement = await shared()
    })
    expect(await call(bearer, 'set_audience', { slug: 'doc', visibility: 'public' })).toMatchObject({
      value: { error: 'conflict' },
    })
    expect(await stored(replacement)).toMatchObject({ visibility: 'private', changes: [] })

    application.answer = (current) =>
      current.path.endsWith('/groups') ? 'fail' : directory(manager, entries)(current)
    const unavailable = { isError: true, value: { error: 'unavailable', retryable: true } }
    expect(await call(bearer, 'set_audience', { ...change, slug: 'moved' })).toMatchObject(unavailable)
    expect(await call(bearer, 'get_artefact', { slug: 'moved' })).toMatchObject(unavailable)

    application.answer = directory(manager, entries)
    duringFirst('groups', () => db.prepare('UPDATE api_tokens SET revoked_at = 1').run())
    expect(await call(bearer, 'set_audience', { ...change, slug: 'moved' })).toMatchObject({
      value: { error: 'forbidden' },
    })
    expect(await stored(id)).toEqual(before)
    expect((await outcomes()).slice(1)).toEqual([
      ['mcp.set_audience', 'failed'],
      ['mcp.set_audience', 'failed'],
      ['mcp.set_audience', 'unavailable'],
      ['mcp.get_artefact', 'unavailable'],
      ['mcp.set_audience', 'denied'],
    ])
  })

  it('removes the actor’s own last grant, then answers from the next lookup', async () => {
    const id = await shared()
    await db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE id = ?").bind(id).run()
    const bearer = await token('user-1')
    const { presentation } = (await read(bearer)).audience
    expect(await call(bearer, 'set_audience', { slug: 'doc', groups: [], presentation })).toMatchObject({
      isError: false,
      value: { groups: [], hiddenGroups: { active: 1, inactive: 1 } },
    })
    expect(await call(bearer, 'get_artefact', { slug: 'doc' })).toMatchObject({
      isError: true,
      value: { error: 'not_found' },
    })
    expect((await stored(id)).grants).toEqual(['grp-board:editor', 'grp-old:reader'])
  })

  it('gives a non-Manager neither the audience nor a group query', async () => {
    const id = await shared()
    application.answer = directory({ groups: ['grp-design'] }, entries)
    const bearer = await token('user-3')
    expect(await read(bearer)).not.toHaveProperty('audience')
    expect(await call(bearer, 'set_audience', { slug: 'doc', visibility: 'public' })).toMatchObject({
      value: { error: 'forbidden' },
    })
    expect(groupQueries()).toEqual([])
    expect((await stored(id)).visibility).toBe('private')
  })

  it('searches the groups the actor may discover, one operation per page', async () => {
    application.answer = directory({}, entries)
    const bearer = await token('user-1')
    const first = await call(bearer, 'list_groups', { query: 'label' })
    expect(first.value).toEqual({
      groups: [
        { reference: 'grp-team', label: 'Team label', kind: 'team', affiliation: 'internal', active: true },
        {
          reference: 'grp-design',
          label: 'Design label',
          kind: 'team',
          affiliation: 'internal',
          active: true,
        },
      ],
      nextCursor: '2',
    })
    const second = await call(bearer, 'list_groups', { query: 'label', cursor: first.value.nextCursor })
    expect(second.value).toMatchObject({
      groups: [{ reference: 'grp-guests' }, { reference: 'grp-archived', active: false }],
    })
    expect(second.value).not.toHaveProperty('nextCursor')
    expect(new Set(lookups().map(({ body }) => body.operation_id)).size).toBe(2)
    expect(groupQueries().map(({ body }) => body.search)).toEqual([
      { text: 'label', limit: 20 },
      { text: 'label', limit: 20, cursor: '2' },
    ])

    reset()
    application.answer = directory({ affiliation: 'external' }, entries)
    expect(await call(bearer, 'list_groups')).toMatchObject({ value: { error: 'forbidden' } })
    expect(groupQueries()).toEqual([])
    application.answer = () => 'fail'
    expect(await call(bearer, 'list_groups')).toMatchObject({ value: { error: 'unavailable' } })
    expect((await outcomes()).map(([, outcome]) => outcome)).toEqual([
      'allowed',
      'allowed',
      'denied',
      'unavailable',
    ])
  })
})

const decode = (value: string) =>
  value.replace(/&(quot|amp|#39|lt|gt);/g, (_, name: string) => {
    const characters: Record<string, string> = { quot: '"', amp: '&', '#39': "'", lt: '<', gt: '>' }
    return characters[name]
  })
const attribute = (tag: string, name: string) => {
  const value = new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]
  return value === undefined ? undefined : decode(value)
}

// The access form's fields as a browser submits them: hidden inputs and the selected options.
function accessForm(html: string) {
  const form = /<form class="forge-action"(?:(?!<\/form>)[\s\S])*name="presentation"[\s\S]*?<\/form>/.exec(
    html,
  )
  if (!form) throw new Error('Missing access form')
  const fields = new URLSearchParams({ action: 'access' })
  for (const [tag] of form[0].matchAll(/<input type="hidden"[^>]*>/g))
    fields.append(attribute(tag, 'name') ?? '', attribute(tag, 'value') ?? '')
  for (const [select] of form[0].matchAll(/<select[\s\S]*?<\/select>/g)) {
    const options = [...select.matchAll(/<option[^>]*>/g)].map(([tag]) => tag)
    const chosen = options.find((tag) => /\sselected\b/.test(tag)) ?? options[0]
    fields.append(attribute(select, 'name') ?? '', attribute(chosen, 'value') ?? '')
  }
  return fields
}

// Replaces one group's choice in the submitted fields; a new group's row starts empty.
function choose(fields: URLSearchParams, reference: string, access: string) {
  const rows = fields.getAll('grant')
  const shown = rows.findIndex((row) => row !== '' && JSON.parse(row)[0] === reference)
  const at = shown < 0 ? rows.indexOf('') : shown
  if (at < 0) throw new Error(`No row for ${reference}`)
  rows[at] = JSON.stringify([reference, access])
  fields.delete('grant')
  for (const row of rows) fields.append('grant', row)
}

type Session = Awaited<ReturnType<typeof signedIn>>
const open = async (session: Session, path = '/artefacts/doc') => (await visit(session, path)).text()
function submit(session: Session, fields: URLSearchParams, path = '/artefacts/doc', target = runtime) {
  const headers = { 'content-type': 'application/x-www-form-urlencoded', origin: manage }
  return visit(session, path, { method: 'POST', headers, body: fields.toString() }, target)
}
const shownNext = async (session: Session, response: Response, target = runtime) => {
  const { pathname, search } = location(response)
  const next = await visit(
    session,
    pathname + search,
    { headers: { 'Sec-Fetch-Site': 'same-origin' } },
    target,
  )
  return { pathname, html: await next.text() }
}

describe('delegated access form in Manage', () => {
  it('saves visibility, internal access and a chosen group from the page, in one write', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const html = await open(session, '/artefacts/doc?add=grp-guests')
    expect(html).toContain('Team label')
    expect(html).toContain('2 groups you cannot see are on the access list (1 active, 1 inactive).')
    expect(html).not.toMatch(hiddenText)
    expect(lookups()).toHaveLength(1)
    expect(groupQueries()).toHaveLength(1)

    const fields = accessForm(html)
    expect(fields.getAll('grant')).toHaveLength(3)
    // The added group needs an explicit level.
    expect((await submit(session, fields)).status).toBe(400)
    choose(fields, 'grp-guests', 'reader')
    choose(fields, 'grp-design', 'remove')
    fields.set('visibility', 'public')
    fields.set('internalAccess', 'editor')
    reset()
    const french = { ...runtime, config: { ...runtime.config, locale: 'fr' as const } }
    const saved = await submit(session, fields, '/artefacts/doc', french)
    expect(lookups()).toHaveLength(1)
    expect(groupQueries()).toHaveLength(1)
    expect(await stored(id)).toEqual({
      visibility: 'public',
      internal: 'editor',
      grants: ['grp-board:editor', 'grp-guests:reader', 'grp-old:reader', 'grp-team:manager'],
      changes: ['artefact.audience', 'artefact.visibility'],
    })
    const next = await shownNext(session, saved, french)
    expect(next.pathname).toBe('/artefacts/doc')
    expect(next.html).toContain('Accès enregistrés.')
    expect(next.html).toContain('2 groupes que vous ne pouvez pas voir sont dans la liste des accès')
  })

  it('removes hidden grants only with the checked confirmation', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const html = await open(session)
    expect(html).toContain('Remove all 2 groups I cannot see')
    expect((await submit(session, accessForm(html))).status).toBe(303)
    expect((await stored(id)).changes).toEqual([])
    const fields = accessForm(html)
    fields.set('removeHidden', 'all')
    await submit(session, fields)
    expect((await stored(id)).grants).toEqual(['grp-design:reader', 'grp-team:manager'])
  })

  it('saves a document at the 50-grant cap with the longest encoded references', async () => {
    const id = await document('doc')
    const many: Record<string, DirectoryEntry> = { ...entries }
    await grantReference(id, 'grp-team', 'manager')
    for (let at = 10; at < 59; at++) {
      const reference = `${'界'.repeat(254)}${at}`
      many[reference] = { label: `Label ${at}` }
      await grantReference(id, reference, 'reader')
    }
    application.answer = directory(manager, many)
    const session = await signedIn('ada', 'user-ada')
    const fields = accessForm(await open(session, '/artefacts/doc?add=grp-design'))
    expect(fields.toString().length).toBeGreaterThan(100_000)
    choose(fields, 'grp-design', 'remove')
    fields.set('visibility', 'public')
    expect((await submit(session, fields)).status).toBe(303)
    expect(await stored(id)).toMatchObject({ visibility: 'public', changes: ['artefact.visibility'] })
    expect((await stored(id)).grants).toHaveLength(50)
  })

  it('describes each choice again and never says why one is lost', async () => {
    await shared()
    const session = await signedIn('ada', 'user-ada')
    const page = (ref: string) => open(session, `/artefacts/doc?add=${ref}`)
    for (const ref of ['grp-board', 'grp-archived', 'grp-nowhere']) {
      const html = await page(ref)
      expect(html).toContain('The group you chose cannot be added.')
      expect(html).not.toContain(ref)
      expect(accessForm(html).getAll('grant')).toHaveLength(2)
    }
    expect((await visit(session, '/artefacts/doc?add=')).status).toBe(400)

    // A choice offered by the page and hidden before the save grants nothing.
    const fields = accessForm(await page('grp-guests'))
    choose(fields, 'grp-guests', 'reader')
    application.answer = directory(manager, { ...entries, 'grp-guests': {} })
    expect((await submit(session, fields)).status).toBe(400)
  })

  it('refuses a stale, truncated or replaced form and changes nothing', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const fields = accessForm(await open(session))
    const conflict = async () => {
      const response = await submit(session, fields)
      expect((await shownNext(session, response)).html).toContain('conflicts with the current state')
    }
    // Someone else closed both: saving the old form restores neither, since it names no change to them.
    await db.prepare("UPDATE artefacts SET visibility = 'public' WHERE id = ?").bind(id).run()
    const older = accessForm(await open(session))
    await db
      .prepare("UPDATE artefacts SET visibility = 'private', internal_access = 'none' WHERE id = ?")
      .bind(id)
      .run()
    expect((await submit(session, older)).status).toBe(303)
    expect(await stored(id)).toMatchObject({ visibility: 'private', internal: 'none', changes: [] })
    await db.prepare("UPDATE artefacts SET internal_access = 'reader' WHERE id = ?").bind(id).run()
    await db
      .prepare("UPDATE artefact_grants SET access = 'editor' WHERE delegated_group = 'grp-design'")
      .run()
    await conflict()
    await db
      .prepare("UPDATE artefact_grants SET access = 'reader' WHERE delegated_group = 'grp-design'")
      .run()

    // A grant whose row is missing stays, even when another row is submitted twice.
    const [design, team] = fields.getAll('grant')
    for (const rows of [[], [team], [team, JSON.stringify(['grp-team', 'remove'])], [team, team]]) {
      const lossy = new URLSearchParams(fields)
      lossy.delete('grant')
      for (const row of rows) lossy.append('grant', row)
      const response = await submit(session, lossy)
      expect((await shownNext(session, response)).html).toContain('invalid values')
    }
    expect(JSON.parse(design)[0]).toBe('grp-design')
    expect((await stored(id)).changes).toEqual([])
    reset()
    const standalone = new URLSearchParams({
      action: 'access',
      visibility: 'public',
      internalAccess: 'none',
      groups: '',
      grantSnapshot: '00',
      artefactId: id,
    })
    expect((await submit(session, standalone)).status).toBe(400)
    expect(application.calls).toEqual([])

    await db.prepare("UPDATE artefacts SET slug = 'moved' WHERE id = ?").bind(id).run()
    const replacement = await shared()
    await conflict()
    expect(await stored(replacement)).toMatchObject({ changes: [] })
    expect(await stored(id)).toMatchObject({ visibility: 'private', internal: 'reader', changes: [] })

    application.answer = directory({}, entries)
    fields.set('visibility', 'public')
    expect((await submit(session, fields, '/artefacts/moved')).status).toBe(404)
    application.answer = (current) =>
      current.path.endsWith('/groups') ? 'fail' : directory(manager, entries)(current)
    expect((await submit(session, fields, '/artefacts/moved')).status).toBe(503)
    expect((await visit(session, '/artefacts/moved')).status).toBe(503)
    expect((await stored(id)).changes).toEqual([])
  })

  it('lands in the catalogue with the notice after removing the actor’s own last grant', async () => {
    const id = await shared()
    await db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE id = ?").bind(id).run()
    const session = await signedIn('ada', 'user-ada')
    const fields = accessForm(await open(session))
    choose(fields, 'grp-team', 'remove')
    reset()
    const next = await shownNext(session, await submit(session, fields))
    expect(next.pathname).toBe('/artefacts')
    expect(next.html).toContain('Access saved.')
    expect(next.html).not.toContain('/artefacts/doc')
    // One lookup for the save and one for the next page; none to choose where to land.
    expect(lookups()).toHaveLength(2)
    expect((await visit(session, '/artefacts/doc')).status).toBe(404)
  })

  it('neither retries nor reports an uncertain write, and commits nothing for an ended session', async () => {
    const id = await shared()
    const session = await signedIn('ada', 'user-ada')
    const fields = accessForm(await open(session))
    fields.set('visibility', 'public')
    // The write commits, but its acknowledgement is lost.
    let writes = 0
    const lossy = new Proxy(db, {
      get(target, name) {
        if (name === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements)
            if (statements.length < 5) return results
            writes += 1
            throw new Error('Network connection lost')
          }
        const value = Reflect.get(target, name)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    reset()
    const response = await submit(session, fields, '/artefacts/doc', {
      ...runtime,
      env: { ...runtime.env, DB: lossy },
    })
    // The page claims neither success nor refusal, and asks for no automatic retry.
    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBeNull()
    expect(await response.text()).not.toContain('Access saved.')
    expect(writes).toBe(1)
    expect(lookups()).toHaveLength(1)
    expect((await outcomes()).at(-1)).toEqual(['manage.artefact_action', 'failed'])
    // Submitting the form again by hand is a new operation that finds nothing left to change.
    expect((await submit(session, fields)).status).toBe(303)
    expect((await stored(id)).changes).toEqual(['artefact.visibility'])

    const fresh = accessForm(await open(session))
    fresh.set('visibility', 'private')
    duringFirst('groups', () => db.prepare('UPDATE sessions SET revoked_at = 1').run())
    expect((await submit(session, fresh)).status).toBe(404)
    expect((await stored(id)).visibility).toBe('public')
  })
})

describe('delegated group directory in Manage', () => {
  it('searches read-only and carries the choice to the document’s form', async () => {
    await shared()
    const session = await signedIn('ada', 'user-ada')
    const params = new URLSearchParams({ query: 'label', artefact: 'doc' })
    const html = await open(session, `/groups?${params}`)
    expect(lookups()).toHaveLength(1)
    expect(groupQueries().map(({ body }) => body.describe)).toEqual([undefined])
    const links = [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => decode(href))
    expect(links).toContain('/artefacts/doc?add=grp-team#access')
    expect(links.find((href) => href.includes('cursor=2'))).toContain('artefact=doc')
    expect(html).not.toContain('value="create"')
    // The provider's cursor is opaque, whatever its length.
    const cursor = 'c'.repeat(5000)
    application.answer = (current) => {
      const answer = directory(manager, entries)(current)
      if (answer !== 'fail' && current.body.search && !current.body.search.cursor)
        Object.assign(answer.body as object, { next_cursor: cursor })
      return answer
    }
    const long = decode(/href="(\/groups\?[^"]*cursor=c+)"/.exec(await open(session, '/groups'))?.[1] ?? '')
    expect((await visit(session, long)).status).toBe(200)
    expect(groupQueries().at(-1)?.body.search?.cursor).toBe(cursor)
    application.answer = directory(manager, entries)
    const plain = await open(session, '/groups?query=archived')
    expect(plain).toContain('Archived label')
    expect(plain).not.toContain('/artefacts/undefined')

    reset()
    expect((await visit(session, '/groups?artefact=No')).status).toBe(400)
    expect(application.calls).toEqual([])
    application.answer = directory({ affiliation: 'external' }, entries)
    expect((await visit(session, '/groups')).status).toBe(403)
    application.answer = () => 'fail'
    expect((await visit(session, '/groups')).status).toBe(503)
    // Local group administration stays closed.
    const created = await submit(session, new URLSearchParams({ action: 'create' }), '/groups')
    expect(created.status).toBe(404)
    expect((await visit(session, '/groups/local-team')).status).toBe(404)
  })
})
