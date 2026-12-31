import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import type { Member } from '../src/core'
import {
  createShareLink,
  deleteArtefact,
  getArtefact,
  listDeletedArtefacts,
  publish,
  restoreDeletedArtefact,
} from '../src/core/artefacts'
import { purgeArtefact, resumeArtefactPurge } from '../src/core/purge'
import { createGroup } from './groups-helpers'
import {
  admin,
  type Browser,
  configuredEnv,
  documentPage,
  formValue,
  location,
  navigation,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const slug = 'reused-report'
const detail = `/artefacts/${slug}`
const deleted = '/admin/deleted'

async function fixture() {
  const owner = await mockProvider().signedIn(runtime(), admin)
  const env = configuredEnv()
  const config = configuration(env)
  const member = await env.DB.prepare(
    'SELECT id, kind, name, email, role, affiliation, status FROM members WHERE email = ?',
  )
    .bind(`${admin}@example.test`)
    .first<Member>()
  if (!config || !member) throw new Error('Expected an active admin and test configuration')
  return { owner, member, core: { env, config } }
}

async function html(owner: Browser, path: string | URL) {
  const response = await owner.request(path, { headers: { ...navigation, 'Sec-Fetch-Site': 'same-origin' } })
  expect(response.status).toBe(200)
  return response.text()
}

function actionForm(page: string, action: string) {
  const form = page
    .match(/<form\b[^>]*>[\s\S]*?<\/form>/g)
    ?.find((value) => value.includes(`name="action" value="${action}"`))
  if (!form) throw new Error(`Missing ${action} form`)
  return form
}

async function expectConflict(owner: Browser, path: string, values: Record<string, string>, landing = path) {
  const response = await owner.post(path, values)
  expect(response.status, values.action).toBe(303)
  const destination = location(response)
  expect(destination.pathname).toBe(landing)
  expect(await html(owner, destination), values.action).toContain(
    'The change conflicts with the current state.',
  )
}

function edition(title: string) {
  return { slug, title, mode: 'replace' as const, files: [{ path: 'index.html', content: title }] }
}

it('refuses cached audience, revision restore, share management, rename and delete on a replacement', async () => {
  const { owner, member, core } = await fixture()
  const group = await createGroup(owner, 'stale-grant', 'Stale grant')
  await publish(core, member, edition('Original first edition'))
  await publish(core, member, edition('Original second edition'))
  await createShareLink(core, member, { slug })
  const original = await html(owner, documentPage(slug))
  const revisionForm = actionForm(original, 'restore-revision')
  const artefactId = formValue(revisionForm, 'artefactId')

  await deleteArtefact(core, member, slug)
  expect(await purgeArtefact(core, member, artefactId)).toEqual({ done: true })
  await publish(core, member, edition('Replacement first edition'))
  await publish(core, member, edition('Replacement second edition'))

  const actions = [
    [
      'access',
      {
        visibility: 'public',
        internalAccess: 'none',
        groups: '',
        groupChoice: `stale-grant ${group.groupId}`,
        groupAccess: 'reader',
        grantSnapshot: formValue(actionForm(original, 'access'), 'grantSnapshot'),
      },
    ],
    ['restore-revision', { revision: formValue(revisionForm, 'revision') }],
    ['create-share', { label: 'Stale link' }],
    ['revoke-all', { confirmedCount: '1' }],
    ['rename', { slug: 'renamed-by-stale-form' }],
    ['delete', {}],
  ] as const
  for (const [action, values] of actions) {
    const formId = formValue(actionForm(original, action), 'artefactId')
    expect(formId).toBe(artefactId)
    await expectConflict(owner, detail, { action, ...values, artefactId: formId }, `/view/${slug}`)
  }
  expect(await getArtefact(core, { actor: member, groups: null }, slug)).toMatchObject({
    title: 'Replacement second edition',
    revision: 2,
    visibility: 'private',
    audience: { internalAccess: 'editor', groups: [] },
    shareLinks: [],
  })
})

it('refuses cached deleted restore and purge forms on a deleted replacement', async () => {
  const { owner, member, core } = await fixture()
  await publish(core, member, edition('Original'))
  await deleteArtefact(core, member, slug)
  const original = await html(owner, deleted)
  const restore = actionForm(original, 'restore')
  const purge = actionForm(original, 'purge')
  const id = formValue(purge, 'id')
  expect(formValue(restore, 'artefactId')).toBe(id)

  expect(await purgeArtefact(core, member, id)).toEqual({ done: true })
  await publish(core, member, edition('Replacement'))
  await deleteArtefact(core, member, slug)
  const replacement = await listDeletedArtefacts(core, member)
  expect(replacement.artefacts).toEqual([
    expect.objectContaining({ title: 'Replacement', slug, restorable: true, purging: false }),
  ])
  expect(replacement.artefacts[0].id).not.toBe(id)

  await expectConflict(owner, deleted, {
    action: 'restore',
    slug: formValue(restore, 'slug'),
    artefactId: formValue(restore, 'artefactId'),
  })
  await expectConflict(owner, deleted, { action: 'purge', id, slug: formValue(purge, 'slug') })
  expect(await listDeletedArtefacts(core, member)).toEqual(replacement)
})

it('takes no deletion date in a standalone restore form, and compares any date in the core', async () => {
  const { owner, member, core } = await fixture()
  const { DB: db } = core.env
  await publish(core, member, edition('Deleted twice'))
  const id = (await db.prepare('SELECT id FROM artefacts').first<string>('id')) ?? ''
  const current = Date.now()
  const trash = () => db.prepare('UPDATE artefacts SET deleted_at = ?').bind(current).run()
  const date = () => db.prepare('SELECT deleted_at FROM artefacts').first('deleted_at')
  const restore = { action: 'restore', slug, artefactId: id }
  await trash()
  for (const deletedAt of [current - 1, current])
    expect((await owner.post(deleted, { ...restore, deletedAt: String(deletedAt) })).status).toBe(400)
  await expect(restoreDeletedArtefact(core, member, slug, id, null, current - 1)).rejects.toMatchObject({
    code: 'conflict',
  })
  expect(await date()).toBe(current)
  expect((await owner.post(deleted, restore)).status).toBe(303)
  expect(await date()).toBeNull()
  for (const shown of [current, undefined]) {
    await trash()
    await restoreDeletedArtefact(core, member, slug, id, null, shown)
    expect(await date()).toBeNull()
  }
})

it('purges only under the slug a caller names, whether the purge is absent, underway or finished', async () => {
  const { member, core } = await fixture()
  const { DB: db } = core.env
  await publish(core, member, edition('Purged document'))
  const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first<string>('id')
  if (!id) throw new Error('Expected a document')
  const conflict = { code: 'conflict' }
  const written = () =>
    db.prepare("SELECT count(*) AS n FROM audit_log WHERE action LIKE 'artefact.purge%'").first('n')

  // Live, then deleted under another slug.
  await expect(purgeArtefact(core, member, id, slug)).rejects.toMatchObject(conflict)
  await deleteArtefact(core, member, slug)
  await expect(purgeArtefact(core, member, id, 'former')).rejects.toMatchObject(conflict)
  expect(await db.prepare('SELECT 1 FROM artefact_purges').first()).toBeNull()

  // Underway, before and after the document's removal.
  await db.prepare('INSERT INTO artefact_purges (slug, artefact_id) VALUES (?, ?)').bind(slug, id).run()
  await expect(purgeArtefact(core, member, id, 'former')).rejects.toMatchObject(conflict)
  expect(await db.prepare('SELECT 1 FROM artefacts WHERE id = ?').bind(id).first()).not.toBeNull()
  expect(await written()).toBe(0)
  expect(await purgeArtefact(core, member, id, slug)).toEqual({ done: true })
  await db.prepare('INSERT INTO artefact_purges (slug, artefact_id) VALUES (?, ?)').bind(slug, id).run()
  await expect(purgeArtefact(core, member, id, 'former')).rejects.toMatchObject(conflict)
  expect(await resumeArtefactPurge(core, id)).toEqual({ done: true })

  // Finished: a named slug no longer matches anything; the ID alone reports the end.
  await expect(purgeArtefact(core, member, id, slug)).rejects.toMatchObject(conflict)
  expect(await purgeArtefact(core, member, id)).toEqual({ done: true })
})
