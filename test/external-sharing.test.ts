import { beforeEach, describe, expect, it } from 'vitest'
import { configuration, type Runtime } from '../src/config'
import { deleteArtefact } from '../src/core/artefact-settings'
import {
  createShareLink,
  getShareLink,
  publish,
  restoreDeletedArtefact,
  restoreRevision,
  revokeShareLink,
  setAudience,
  setVisibility,
} from '../src/core/artefacts'
import { hexChecksum } from '../src/core/blobs'
import type { Member } from '../src/core/index'
import { purgeArtefact } from '../src/core/purge'
import { createShortLink, updateShortLink } from '../src/core/short-links'
import { createUploads } from '../src/core/uploads'
import { db, localGroup, localMember, seedFounder } from './actor-projection-helpers'
import { configuredEnv, setupStorage } from './http'

setupStorage()

// Synthetic standalone instances: the restriction on, with designated group `sharing`, and off.
const shortOrigin = 'https://short.forge.example'
function core(externalSharing?: object): Runtime {
  const env = configuredEnv({
    SHORT_ORIGIN: shortOrigin,
    ...(externalSharing && { EXTERNAL_SHARING: JSON.stringify(externalSharing) }),
  })
  const config = configuration(env)
  if (!config) throw new Error('Expected a valid configuration')
  return { env, config }
}
const restricted = core({ restricted: true, group: 'sharing' })
const unrestricted = core()

let owner: Member
let sharer: Member
let admin: Member
let outsider: Member
beforeEach(async () => {
  await seedFounder()
  owner = await localMember('owner')
  sharer = await localMember('sharer')
  admin = await localMember('admin', { role: 'admin' })
  outsider = await localMember('outsider')
  // The capability group; `sharer` and the admin `capable` hold it, nobody else.
  await localMember('capable', { role: 'admin' })
  await localGroup('sharing', ['sharer', 'capable'])
  await localGroup('client-a', [], 'external')
  await localGroup('client-b', [], 'external')
  await localGroup('team', ['sharer'])
})

const page = (content = '<p>Synthetic</p>') => [{ path: 'index.html', content }]

async function stored(content: string) {
  const hash = hexChecksum(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)))
  return (await restricted.env.BLOBS.head(`blobs/${hash}`)) !== null
}

// The restricted instance, running `change` right before the operation's first write batch.
function racing(change: () => Promise<unknown>): Runtime {
  let raced = false
  const DB = new Proxy(db, {
    get(target, property) {
      if (property !== 'batch') {
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      }
      return async (statements: D1PreparedStatement[]) => {
        if (!raced) {
          raced = true
          await change()
        }
        return target.batch(statements)
      }
    },
  })
  return { ...restricted, env: { ...restricted.env, DB } }
}
const reader = (group: string) => ({ group, access: 'reader' as const })

// A document of `owner`, published off the restriction, where `sharer` is a Manager through `team`.
type Grant = { group: string; access: 'reader' | 'editor' | 'manager' }
async function document(slug = 'doc', groups: Grant[] = [reader('client-a')]) {
  await publish(unrestricted, owner, {
    slug,
    mode: 'replace',
    files: page(),
    audience: { internalAccess: 'none', groups: [{ group: 'team', access: 'manager' }, ...groups] },
  })
  const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
  if (!id) throw new Error('Expected a document')
  return id
}

// Everything an operation may write about a document.
async function snapshot(id: string) {
  const rows = await db.batch([
    db
      .prepare('SELECT visibility, internal_access, current_revision, deleted_at FROM artefacts WHERE id = ?')
      .bind(id),
    db
      .prepare('SELECT group_id, access FROM artefact_grants WHERE artefact_id = ? ORDER BY group_id')
      .bind(id),
    db.prepare('SELECT id, revoked_at FROM share_links WHERE artefact_id = ? ORDER BY id').bind(id),
    db.prepare('SELECT action FROM audit_log WHERE artefact_id = ? ORDER BY rowid').bind(id),
    db.prepare('SELECT code, share_link_id FROM short_links ORDER BY code'),
  ])
  return rows.map(({ results }) => results)
}

async function refused(id: string, operation: () => Promise<unknown>) {
  const before = await snapshot(id)
  await expect(operation()).rejects.toMatchObject({
    code: 'forbidden',
    message: expect.stringMatching(/External sharing capability/),
  })
  expect(await snapshot(id)).toEqual(before)
}

describe('with the restriction off', () => {
  it('keeps the existing checks for every channel', async () => {
    const id = await document()
    await setAudience(unrestricted, owner, 'doc', { groups: [reader('client-b')] }, id)
    await setVisibility(unrestricted, owner, 'doc', 'public', id)
    const link = await createShareLink(unrestricted, owner, { slug: 'doc' }, id)
    await createShortLink(unrestricted, owner, { target: link.url, code: 'go' })
    const [[head], grants, , , shorts] = await snapshot(id)
    expect(head).toMatchObject({ visibility: 'public' })
    expect(grants).toEqual([{ group_id: 'client-b', access: 'reader' }])
    expect(shorts).toEqual([{ code: 'go', share_link_id: link.id }])
  })
})

describe('opening a new external route', () => {
  it('needs the capability for each channel, owners and admins included', async () => {
    const id = await document()
    for (const actor of [owner, admin]) {
      await refused(id, () => setVisibility(restricted, actor, 'doc', 'public', id))
      await refused(id, () => setAudience(restricted, actor, 'doc', { visibility: 'public' }, id))
      await refused(id, () => createShareLink(restricted, actor, { slug: 'doc' }, id))
    }
    await setVisibility(restricted, sharer, 'doc', 'public', id)
    expect((await snapshot(id))[0]).toMatchObject([{ visibility: 'public' }])
  })

  it('treats replacing group A with group B as a new route, even on a public document', async () => {
    const id = await document()
    await setVisibility(restricted, sharer, 'doc', 'public', id)
    const groups = [{ group: 'team', access: 'manager' as const }]
    await refused(id, () =>
      setAudience(restricted, owner, 'doc', { groups: [...groups, reader('client-b')] }, id),
    )
    // A public document authorizes no share link either.
    await refused(id, () => createShareLink(restricted, owner, { slug: 'doc' }, id))
    await setAudience(restricted, sharer, 'doc', { groups: [...groups, reader('client-b')] }, id)
    expect((await snapshot(id))[1]).toEqual([
      { group_id: 'client-b', access: 'reader' },
      { group_id: 'team', access: 'manager' },
    ])
  })

  it('refuses a combined form as a whole, keeping A when B is refused', async () => {
    const id = await document()
    await refused(id, () =>
      setAudience(
        restricted,
        owner,
        'doc',
        { internalAccess: 'reader', groups: [{ group: 'team', access: 'editor' }, reader('client-b')] },
        id,
      ),
    )
  })

  it('refuses an initial publication or a publication that adds an external group, storing nothing', async () => {
    const audience = { groups: [reader('client-a')] }
    const fresh = '<p>Never stored</p>'
    await expect(
      publish(restricted, owner, { slug: 'new', mode: 'replace', files: page(fresh), audience }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(await db.prepare("SELECT 1 FROM artefacts WHERE slug = 'new'").first()).toBeNull()
    const id = await document('doc', [])
    await refused(id, () =>
      publish(restricted, owner, {
        slug: 'doc',
        mode: 'replace',
        files: page(fresh),
        audience: { groups: [{ group: 'team', access: 'manager' }, reader('client-a')] },
      }),
    )
    expect(await stored(fresh)).toBe(false)
    await publish(restricted, sharer, { slug: 'new', mode: 'replace', files: page(fresh), audience })
    expect(await stored(fresh)).toBe(true)
  })

  // Three separate facts about the bytes of one publication: the object in storage, the committed files that
  // refer to it, and what the document opens. Only the first can outlive a refusal.
  describe('the inline bytes of a combined publication', () => {
    const team = { group: 'team', access: 'manager' as const }
    const content = '<p>Combined</p>'
    const combined = (runtime: Runtime, groups: Grant[], more: object = {}) =>
      publish(runtime, owner, {
        slug: 'doc',
        mode: 'replace',
        files: page(content),
        audience: { groups: [team, ...groups] },
        ...more,
      })
    const keys = async () => (await restricted.env.BLOBS.list()).objects.map(({ key }) => key)
    const references = async (bytes: string) => {
      const hash = hexChecksum(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bytes)))
      const { results } = await db
        .prepare(`SELECT slug, revision FROM files JOIN artefacts ON id = artefact_id
          WHERE sha256 = ? ORDER BY slug, revision`)
        .bind(hash)
        .all()
      return results
    }
    const withdraw = (id: string) =>
      db.prepare("DELETE FROM artefact_grants WHERE artefact_id = ? AND group_id = 'client-a'").bind(id).run()

    it('are not stored when the initial check refuses, and are stored and referenced once authorized', async () => {
      const id = await document()
      await refused(id, () => combined(restricted, [reader('client-b')]))
      expect([await stored(content), await references(content)]).toEqual([false, []])
      expect(await combined(restricted, [reader('client-a')])).toMatchObject({ revision: 2 })
      expect([await stored(content), await references(content)]).toEqual([
        true,
        [{ slug: 'doc', revision: 2 }],
      ])
    })

    it.each([
      ['its audience', {}, withdraw, 'forbidden'],
      [
        'its revision',
        { expectedRevision: 1 },
        () => publish(unrestricted, sharer, { slug: 'doc', mode: 'merge', files: page('<p>Competing</p>') }),
        'conflict',
      ],
      [
        'its slug',
        { slug: 'new', audience: { groups: [team] } },
        () => publish(unrestricted, sharer, { slug: 'new', mode: 'merge', files: page('<p>Competing</p>') }),
        'conflict',
      ],
    ] as [string, object, (id: string) => Promise<unknown>, string][])(
      'stay stored, unreferenced and closed when %s changes after that check',
      async (_, more, change, code) => {
        const id = await document()
        let known: unknown
        const everything = async () => [
          await snapshot(id),
          (await db.prepare('SELECT * FROM audit_log ORDER BY rowid').all()).results,
          (await db.prepare('SELECT * FROM artefact_grants ORDER BY rowid').all()).results,
          (await db.prepare('SELECT * FROM files ORDER BY rowid').all()).results,
          (await db.prepare('SELECT * FROM revisions ORDER BY rowid').all()).results,
        ]
        const raced = racing(async () => {
          expect(await stored(content)).toBe(false)
          await change(id)
          known = await everything()
        })
        await expect(combined(raced, [reader('client-a')], more)).rejects.toMatchObject({ code })
        expect(await everything()).toEqual(known)
        expect([await stored(content), await references(content)]).toEqual([true, []])
        // Nor does knowing the hash: Forge asks for the bytes again.
        const bytes = new TextEncoder().encode(content)
        const sha256 = hexChecksum(await crypto.subtle.digest('SHA-256', bytes))
        const { files } = await createUploads(
          restricted,
          { ...owner, generation: 1 },
          { slug: 'fresh', files: [{ path: 'index.html', size: bytes.length, sha256 }] },
        )
        expect(files).toEqual([{ path: 'index.html', uploadId: expect.any(String), url: expect.any(String) }])
      },
    )

    it('add no object when another revision already refers to them', async () => {
      const id = await document()
      await document('other', [])
      const [before, held] = [await keys(), await references('<p>Synthetic</p>')]
      expect(held).toHaveLength(2)
      const raced = racing(() => withdraw(id))
      await expect(combined(raced, [reader('client-a')], { files: page() })).rejects.toMatchObject({
        code: 'forbidden',
      })
      expect([await keys(), await references('<p>Synthetic</p>')]).toEqual([before, held])
    })

    it('are out of reach of the purge of the document once refused, unlike those it published', async () => {
      const id = await document()
      const raced = racing(() => withdraw(id))
      await expect(combined(raced, [reader('client-a')])).rejects.toMatchObject({ code: 'forbidden' })
      await deleteArtefact(restricted, owner, 'doc', id)
      let done = false
      for (let step = 0; step < 5 && !done; step++) ({ done } = await purgeArtefact(restricted, admin, id))
      expect(done).toBe(true)
      expect([await stored('<p>Synthetic</p>'), await stored(content)]).toEqual([false, true])
    })
  })

  it('decides with the live audience when a kept external grant is removed meanwhile', async () => {
    const id = await document()
    const removed = racing(() =>
      db
        .prepare("DELETE FROM artefact_grants WHERE artefact_id = ? AND group_id = 'client-a'")
        .bind(id)
        .run(),
    )
    const groups = [{ group: 'team', access: 'manager' as const }, reader('client-a')]
    await expect(setAudience(removed, owner, 'doc', { groups }, id)).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect((await snapshot(id))[1]).toEqual([{ group_id: 'team', access: 'manager' }])
  })

  it('checks capability and document rights together', async () => {
    const id = await document()
    // The capability without Manager access answers as the ordinary check does.
    await localGroup('outsiders', ['outsider'])
    await db
      .prepare(
        "INSERT INTO group_members (group_id, member_id, added_by, added_at) VALUES ('sharing', 'outsider', NULL, 1)",
      )
      .run()
    await expect(createShareLink(restricted, outsider, { slug: 'doc' }, id)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('treats a missing or archived designated group as nobody holding the capability', async () => {
    const id = await document()
    for (const runtime of [core({ restricted: true }), core({ restricted: true, group: 'missing' })])
      await refused(id, () => createShareLink(runtime, sharer, { slug: 'doc' }, id))
    await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'sharing'").run()
    await refused(id, () => createShareLink(restricted, sharer, { slug: 'doc' }, id))
  })

  it('applies a withdrawal to the next operation, keeping the routes already open', async () => {
    const id = await document()
    const first = await createShareLink(restricted, sharer, { slug: 'doc' }, id)
    await db.prepare("DELETE FROM group_members WHERE group_id = 'sharing' AND member_id = 'sharer'").run()
    await refused(id, () => createShareLink(restricted, sharer, { slug: 'doc' }, id))
    expect(await getShareLink(restricted, sharer, first.id)).toEqual({ url: first.url })
  })

  it('reads the capability at the write, not when the operation read the document', async () => {
    const id = await document()
    // The membership ends between the operation's reads and its batch.
    const withdrawn = racing(() => db.prepare("DELETE FROM group_members WHERE group_id = 'sharing'").run())
    await refused(id, () => setVisibility(withdrawn, sharer, 'doc', 'public', id))
  })

  it('creates or moves a short link to a share link only with the capability', async () => {
    const id = await document()
    const first = await createShareLink(restricted, sharer, { slug: 'doc' }, id)
    const second = await createShareLink(restricted, sharer, { slug: 'doc' }, id)
    await refused(id, () => createShortLink(restricted, owner, { target: first.url, code: 'go' }))
    // Any other URL opens nothing.
    await createShortLink(restricted, owner, { target: 'https://example.test/page', code: 'web' })
    await createShortLink(restricted, sharer, { target: first.url, code: 'go' })
    const link = await db
      .prepare(
        "SELECT id, target_url AS targetUrl, share_link_id AS shareLinkId FROM short_links WHERE code = 'go'",
      )
      .first<{ id: string; targetUrl: null; shareLinkId: string }>()
    if (!link) throw new Error('Expected a short link')
    // Keeping the share target opens nothing; moving to another share link does.
    await updateShortLink(restricted, owner, { code: 'go', target: first.url }, link)
    await refused(id, () => updateShortLink(restricted, owner, { code: 'go', target: second.url }, link))
    await updateShortLink(restricted, sharer, { code: 'go', target: second.url }, link)
  })
})

describe('changing what is already exposed', () => {
  it('lets an Editor publish files and restore a revision of an exposed document', async () => {
    const editor = await localMember('editor')
    await localGroup('editors', ['editor'])
    const id = await document('doc', [reader('client-a'), { group: 'editors', access: 'editor' }])
    await setVisibility(restricted, sharer, 'doc', 'public', id)
    await createShareLink(restricted, sharer, { slug: 'doc' }, id)
    await publish(restricted, editor, {
      slug: 'doc',
      mode: 'replace',
      title: 'Edited',
      files: page('<p>Edited</p>'),
    })
    await restoreRevision(restricted, editor, 'doc', 1)
    const [[head]] = await snapshot(id)
    expect(head).toMatchObject({ current_revision: 3, visibility: 'public' })
  })
  it('lets an Editor or Manager keep, edit, restore and reduce without the capability', async () => {
    const id = await document()
    await setVisibility(restricted, sharer, 'doc', 'public', id)
    const link = await createShareLink(restricted, sharer, { slug: 'doc' }, id)
    await publish(restricted, owner, { slug: 'doc', mode: 'replace', files: page('<p>Two</p>') })
    await restoreRevision(restricted, owner, 'doc', 1)
    // The same audience, internal grants and a kept external grant open nothing.
    await setAudience(
      restricted,
      owner,
      'doc',
      {
        visibility: 'public',
        internalAccess: 'reader',
        groups: [{ group: 'team', access: 'editor' }, reader('client-a')],
      },
      id,
    )
    await publish(restricted, owner, {
      slug: 'doc',
      mode: 'merge',
      files: [],
      audience: { groups: [{ group: 'team', access: 'manager' }, reader('client-a')] },
    })
    expect(await getShareLink(restricted, owner, link.id)).toEqual({ url: link.url })
    await revokeShareLink(restricted, owner, link.id)
    await setVisibility(restricted, owner, 'doc', 'private', id)
    await setAudience(restricted, owner, 'doc', { groups: [{ group: 'team', access: 'manager' }] }, id)
    const [[head], grants] = await snapshot(id)
    expect(head).toMatchObject({ visibility: 'private', current_revision: 4 })
    expect(grants).toMatchObject([{ group_id: 'team' }])
  })

  it('keeps an archived recipient grant without a check, unlike the capability group', async () => {
    await localGroup('client-old', [], 'external')
    const id = await document('doc', [reader('client-old')])
    await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'client-old'").run()
    await setAudience(
      restricted,
      owner,
      'doc',
      { groups: [{ group: 'team', access: 'editor' }, reader('client-old')] },
      id,
    )
    expect((await snapshot(id))[1]).toEqual([
      { group_id: 'client-old', access: 'reader' },
      { group_id: 'team', access: 'editor' },
    ])
  })
})

describe('restoring from trash', () => {
  const capable = {
    id: 'capable',
    kind: 'human',
    name: 'capable',
    email: null,
    role: 'admin',
    affiliation: 'internal',
    status: 'active',
  } as Member

  it('needs the capability when an external route would resume, and leaves the document deleted otherwise', async () => {
    const id = await document()
    await deleteArtefact(restricted, owner, 'doc', id)
    await refused(id, () => restoreDeletedArtefact(restricted, admin, 'doc', id))
    await restoreDeletedArtefact(restricted, capable, 'doc', id)
    expect((await snapshot(id))[0]).toMatchObject([{ deleted_at: null }])
  })

  it('resumes a share link or public visibility only with the capability', async () => {
    const id = await document('doc', [])
    await createShareLink(restricted, sharer, { slug: 'doc' }, id)
    await deleteArtefact(restricted, owner, 'doc', id)
    await refused(id, () => restoreDeletedArtefact(restricted, admin, 'doc', id))
  })

  it('restores an internal document, or one whose external group is archived, without it', async () => {
    const internal = await document('internal', [])
    await deleteArtefact(restricted, owner, 'internal', internal)
    await restoreDeletedArtefact(restricted, admin, 'internal', internal)
    await localGroup('client-old', [], 'external')
    const archived = await document('archived', [reader('client-old')])
    await db.prepare("UPDATE groups SET status = 'archived' WHERE id = 'client-old'").run()
    await deleteArtefact(restricted, owner, 'archived', archived)
    await restoreDeletedArtefact(restricted, admin, 'archived', archived)
  })
})
