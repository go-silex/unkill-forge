import { expect, it } from 'vitest'
import { db } from './actor-projection-helpers'
import { delegatedDocument } from './delegated-documents'
import {
  admit,
  application,
  directory,
  environment,
  groupQueries,
  holding,
  lookups,
  setupDelegatedOperations,
  signedIn,
  visit,
} from './delegated-operation-harness'
import { form, hidden, labels, path, readers, rows, select } from './folder-share-helpers'
import { families } from './folders-helpers'
import { setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

it('reviews and shares in delegated mode, with one lookup and one description each time', async () => {
  const target = admit({ ...environment, CATALOGUE_FACETS: families })
  for (const slug of ['plan', 'notes']) {
    const id = await delegatedDocument({ slug, context: 'ctx-unit-a', owner: 'someone', at: 'forge-example' })
    await db.prepare("INSERT INTO artefact_tags (artefact_id, tag) VALUES (?, 'client-acme')").bind(id).run()
  }
  await db
    .prepare(`INSERT INTO catalogue_folders (tag, name, delegated_instance, delegated_group)
      VALUES ('client-acme', 'Acme Holding', 'forge-example', 'grp-client')`)
    .run()
  application.answer = directory(holding('manager'), {
    'grp-client': { label: 'Acme people', affiliation: 'external' },
  })
  const session = await signedIn('chief', 'user-chief')
  const post = async (action: string, fields: string[][]) => {
    application.calls = []
    const response = await visit(session, '/folders/share', form(action, fields), target)
    expect(response.status).toBe(200)
    expect([lookups().length, groupQueries().length]).toEqual([1, 1])
    return response.text()
  }
  const shown = await (await visit(session, path, {}, target)).text()
  // The choice asks no description: it cannot tell whether this member may discover the group.
  expect(shown).not.toContain('grp-client')
  const review = await post('review', select(shown, 'plan', 'notes'))
  expect(review).toContain('Share with Acme people?')
  const result = await post('share', hidden(review))
  expect((await rows(result)).map(([, outcome]) => outcome)).toEqual([
    labels.outcomes.shared,
    labels.outcomes.shared,
  ])
  expect([await readers('plan'), await readers('notes')]).toEqual([1, 1])
})
