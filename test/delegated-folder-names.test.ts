import { expect, it } from 'vitest'
import { folderNames } from '../src/core/folders'
import { artefact, db, delegated } from './actor-projection-helpers'
import {
  admit,
  application,
  confirm,
  environment,
  racing,
  setupDelegatedOperations,
  signedIn,
  visit,
} from './delegated-operation-harness'
import { cards, families } from './folders-helpers'
import { manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

const path = '/admin/folders'
const admin = { administration: { global: true, scopes: [] } }
const target = admit({ ...environment, CATALOGUE_FACETS: families })
const save = (session: { cookie: string }, fields: Record<string, string>, at = target) =>
  visit(
    session,
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams({
        action: 'save',
        tag: 'client-acme',
        name: 'Acme Holding',
        group: '',
        expectedName: '',
        expectedGroup: '',
        ...fields,
      }).toString(),
    },
    at,
  )
const stored = async () =>
  (await db.prepare('SELECT * FROM catalogue_folders ORDER BY tag').all<Record<string, unknown>>()).results

it('lets only the current global administrator name folders, with a reference of its own application', async () => {
  const session = await signedIn('chief', 'user-chief')
  application.answer = confirm({ administration: { global: false, scopes: ['grp-7'] } })
  expect((await visit(session, path, {}, target)).status).toBe(403)
  expect((await save(session, {})).status).toBe(403)
  expect(await stored()).toEqual([])

  application.answer = confirm(admin)
  expect((await save(session, { group: 'grp-acme' })).status).toBe(303)
  const row = { tag: 'client-acme', name: 'Acme Holding', group_id: null, delegated_group: 'grp-acme' }
  expect(await stored()).toMatchObject([row])
  const html = await (await visit(session, path, {}, target)).text()
  expect(html).toContain('grp-acme')
  expect(html).not.toContain('<select name="group"')

  // The reference of another application is never shown as one of this one, and a rename replaces it.
  await db.prepare("UPDATE catalogue_folders SET delegated_instance = 'other-app'").run()
  expect(await (await visit(session, path, {}, target)).text()).not.toContain('grp-acme')
  expect((await save(session, { name: 'Acme Europe', expectedName: 'Acme Holding' })).status).toBe(303)
  expect(await stored()).toMatchObject([
    { name: 'Acme Europe', delegated_instance: null, delegated_group: null },
  ])
})

it('shows names and empty folders by the confirmed affiliation, not the local one', async () => {
  const id = await artefact({ slug: 'shared-one', visibility: 'public' })
  const hidden = await artefact({ slug: 'hidden-one', context: null })
  await db.batch([
    db.prepare("INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, 'client-acme')").bind(id),
    db.prepare("INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, 'client-beta')").bind(hidden),
    db.prepare(`INSERT INTO catalogue_folders (tag, name)
      VALUES ('client-acme', 'Acme Holding'), ('client-beta', 'Beta Holding')`),
  ])
  const session = await signedIn('reader', 'user-reader')
  const shown = async () => cards(await (await visit(session, '/artefacts', {}, target)).text())
  application.answer = confirm()
  expect((await shown()).map(({ text }) => text)).toEqual(['Acme Holding 1 document', 'Beta Holding Empty'])
  await db.prepare("UPDATE members SET affiliation = 'internal', status = 'active' WHERE id = 'reader'").run()
  application.answer = confirm({
    affiliation: 'external',
    administration: { global: false, scopes: [] },
    contexts: [],
  })
  expect((await shown()).map(({ text }) => text)).toEqual(['Acme Holding 1 document'])

  // The names a document's panel reads follow the same facts, and the documents readable at that moment.
  const outsider = await delegated('user-outsider', { affiliation: 'external' })
  expect([...(await folderNames(target, outsider))]).toEqual([['client-acme', 'Acme Holding']])
  await db.prepare("DELETE FROM artefact_tags WHERE tag = 'client-acme'").run()
  expect([...(await folderNames(target, outsider))]).toEqual([])
})

it('writes nothing once the session has ended', async () => {
  const session = await signedIn('chief', 'user-chief')
  application.answer = confirm(admin)
  const raced = racing(() => db.prepare("DELETE FROM sessions WHERE member_id = 'chief'").run())
  const at = { config: target.config, env: { ...raced.env, CATALOGUE_FACETS: families } }
  expect((await save(session, {}, at)).status).not.toBe(200)
  expect(await stored()).toEqual([])
})
