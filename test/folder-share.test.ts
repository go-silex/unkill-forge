import { expect, it } from 'vitest'
import { maxSharedDocuments } from '../src/core/group-share-recipient'
import { db } from './actor-projection-helpers'
import { choices, form, hidden, labels, path, readers, rows, select } from './folder-share-helpers'
import { library } from './folders-helpers'
import { groupFixture, page } from './groups-helpers'
import { type Browser, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()

const send = (browser: Browser, action: string, fields: string[][]) =>
  browser.request('/folders/share', form(action, fields))
async function folder() {
  const fixture = await library()
  const { publish, owner, partners } = fixture
  await publish('plan', ['client-acme', 'type-report'])
  await publish('held', ['client-acme'], true)
  await publish('other', ['client-beta'])
  const link = (group: string) =>
    owner.post('/admin/folders', {
      action: 'save',
      tag: 'client-acme',
      name: 'Acme Holding',
      group,
      expectedName: '',
      expectedGroup: '',
    })
  return { ...fixture, link: () => link(partners.groupId), name: () => link('') }
}

it('goes from a choice to a review, then shares the reviewed documents and no later one', async () => {
  const { owner, publish, guest, link } = await folder()
  await link()
  expect(await page(owner, '/artefacts?facet=client-acme')).toContain(`href="${path}"`)

  const shown = await page(owner, path)
  expect(choices(shown)).toMatchObject([
    { slug: 'held', enabled: true, checked: false },
    { slug: 'plan', enabled: true, checked: false },
  ])
  const review = await (await send(owner, 'review', select(shown, 'plan', 'held'))).text()
  expect(review).toContain('Share with Partner team?')
  expect(await rows(review)).toEqual([
    ['held', '—', expect.stringMatching(/Client/), labels.effects.already],
    ['plan', 'report', expect.any(String), labels.effects.ready],
  ])
  expect(await readers('plan')).toBe(0)

  const response = await send(owner, 'share', hidden(review))
  expect(response.status).toBe(200)
  expect(await rows(await response.text())).toEqual([
    ['held', labels.outcomes.already],
    ['plan', labels.outcomes.shared],
  ])
  expect(await readers('plan')).toBe(1)
  await publish('later', ['client-acme'])
  const seen = await page(guest, '/artefacts')
  expect(seen).toContain('/view/plan')
  expect(seen).not.toContain('/view/later')
})

it('shares no version that appeared after the review', async () => {
  const { owner, call, link } = await folder()
  await link()
  const review = await (await send(owner, 'review', select(await page(owner, path), 'plan'))).text()
  await call('publish', {
    slug: 'plan',
    mode: 'replace',
    expectedRevision: 1,
    files: [{ path: 'index.html', content: 'Nobody reviewed this' }],
  })
  const result = await (await send(owner, 'share', hidden(review))).text()
  expect(await rows(result)).toEqual([['plan', `${labels.outcomes.refused}. ${labels.reasons.changed}`]])
  expect(await readers('plan')).toBe(0)
})

it('shares no document that left the folder, before or after the review', async () => {
  const { owner, link } = await folder()
  await link()
  const shown = await page(owner, path)
  const reviewed = await (await send(owner, 'review', select(shown, 'plan', 'held'))).text()
  await db.batch([
    db.prepare(`UPDATE artefact_tags SET tag = 'client-beta' WHERE tag = 'client-acme'
      AND artefact_id = (SELECT id FROM artefacts WHERE slug = 'plan')`),
    db.prepare("UPDATE artefacts SET archived_at = 1 WHERE slug = 'held'"),
  ])
  const moved = `${labels.outcomes.refused}. ${labels.reasons.moved}`
  const review = await (await send(owner, 'review', select(shown, 'plan', 'held'))).text()
  expect((await rows(review)).map((row) => row.at(-1))).toEqual([
    `${labels.effects.refused}. ${labels.reasons.moved}`,
    `${labels.effects.refused}. ${labels.reasons.moved}`,
  ])
  expect(review).not.toContain('value="share"')
  const result = await (await send(owner, 'share', hidden(reviewed))).text()
  expect((await rows(result)).map((row) => row.at(-1))).toEqual([moved, moved])
  expect(await readers('plan')).toBe(0)
})

it('explains a folder without a group, or with one that changed or closed', async () => {
  const { owner, partners, link, name } = await folder()
  await name()
  const unlinked = await page(owner, path)
  expect(unlinked).toContain(labels.noGroup)
  expect(unlinked).toContain('href="/admin/folders"')
  expect(choices(unlinked)).toEqual([])

  await db.prepare('DELETE FROM catalogue_folders').run()
  await link()
  const shown = await page(owner, path)
  const review = await (await send(owner, 'review', select(shown, 'plan'))).text()
  await db.prepare('UPDATE catalogue_folders SET group_id = NULL').run()
  for (const [action, fields] of [
    ['review', select(shown, 'plan')],
    ['share', hidden(review)],
  ] as const) {
    const response = await send(owner, action, fields)
    expect(response.status).toBe(409)
    expect(await response.text()).toContain(labels.noGroup)
  }
  expect(await readers('plan')).toBe(0)

  await db.batch([
    db.prepare('UPDATE catalogue_folders SET group_id = ?').bind(partners.groupId),
    db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(partners.groupId),
  ])
  expect(await page(owner, path)).toContain(labels.closedGroup)
})

it('offers only what the person may share, and nothing to an external person', async () => {
  const { owner, guest, colleague, link } = await folder()
  await link()
  expect(choices(await page(colleague, path)).map(({ enabled }) => enabled)).toEqual([false, false])
  const fields = select(await page(owner, path), 'plan')
  const review = await (await send(colleague, 'review', fields)).text()
  expect(await rows(review)).toMatchObject([['plan', 'report', expect.any(String), expect.any(String)]])
  expect(review).not.toContain('value="share"')

  expect(await page(guest, '/artefacts?facet=client-acme')).not.toContain('/folders/share')
  const refused = [await guest.request(path), await send(guest, 'review', fields)]
  for (const response of refused) {
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('Partner team')
  }
  expect((await owner.request('/folders/share?facet=client-unknown')).status).toBe(404)
})

it('asks again for an empty or too long choice, and keeps it', async () => {
  const { owner, publish, link } = await folder()
  await link()
  const shown = await page(owner, path)
  expect(await (await send(owner, 'review', hidden(shown))).text()).toContain(labels.chooseOne)
  const more = Array.from({ length: maxSharedDocuments }, (_, at) => `more-${at}`)
  for (const slug of more) await publish(slug, ['client-acme'])
  const again = await (await send(owner, 'review', select(await page(owner, path), 'plan', ...more))).text()
  expect(again).toContain(labels.tooMany)
  expect(choices(again).filter(({ checked }) => checked)).toHaveLength(maxSharedDocuments + 1)
})

it('does not exist without a family of folders', async () => {
  const { owner } = await groupFixture()
  expect((await owner.request(path)).status).toBe(404)
  expect((await send(owner, 'review', [])).status).toBe(404)
})
