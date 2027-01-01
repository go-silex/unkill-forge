import { expect, it } from 'vitest'
import { folderPreviewLabels } from '../src/manage/ui/folder-preview'
import { db } from './actor-projection-helpers'
import { labels, rows } from './folder-share-helpers'
import { library } from './folders-helpers'
import { createGroup, page } from './groups-helpers'
import { type Browser, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const path = '/folders/preview?facet=client-acme'
const text = folderPreviewLabels({ locale: 'en' })
const listed = async (browser: Browser) => (await rows(await page(browser, path))).map(([title]) => title)
const read = async (browser: Browser) => [
  ...new Set(
    Array.from(
      (await page(browser, '/artefacts?facet=client-acme&view=list')).matchAll(/href="\/view\/([a-z-]+)/g),
      ([, slug]) => slug,
    ),
  ),
]

async function folder() {
  const fixture = await library()
  const { publish, owner, partners } = fixture
  const others = await createGroup(owner, 'others', 'Other client')
  for (const slug of ['shared', 'archived', 'deleted', 'private-one'])
    await publish(slug, ['client-acme'], true)
  for (const slug of ['internal', 'open', 'other-client']) await publish(slug, ['client-acme'])
  await publish('elsewhere', ['client-beta'], true)
  await db.batch([
    db.prepare("UPDATE artefacts SET archived_at = 1 WHERE slug = 'archived'"),
    db.prepare("UPDATE artefacts SET deleted_at = 1 WHERE slug = 'deleted'"),
    db.prepare("UPDATE artefacts SET visibility = 'public' WHERE slug = 'open'"),
    db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = 'private-one'"),
    db
      .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
        SELECT id, ?, 'reader', created_by, 1 FROM artefacts WHERE slug = 'other-client'`)
      .bind(others.groupId),
  ])
  const link = (group: string | null) =>
    db
      .prepare(`INSERT INTO catalogue_folders (tag, name, group_id) VALUES ('client-acme', 'Acme Holding', ?)
        ON CONFLICT (tag) DO UPDATE SET group_id = excluded.group_id`)
      .bind(group)
      .run()
  await link(partners.groupId)
  return { ...fixture, link, others }
}

it('lists exactly what a person with only this group reads in the folder', async () => {
  const { owner, guest } = await folder()
  const seen = await read(guest)
  expect(seen).toEqual(['open', 'private-one', 'shared'])
  expect(await listed(owner)).toEqual(seen)
  const html = await page(owner, path)
  for (const said of [text.notice, text.leave]) expect(html).toContain(said)
  expect(html).not.toContain('The client also reads')
  expect(html).toContain('href="/artefacts?facet=client-acme"')
  const main = html.slice(html.indexOf('<table'), html.indexOf('</table>'))
  for (const mark of ['Internal', 'href=', '<form', '<button']) expect(main).not.toContain(mark)
})

it('opens to a person who manages a document of the folder, with only the number of those they cannot read', async () => {
  const { owner, colleague, guest } = await folder()
  const open = '/folders/preview'
  const catalogue = '/artefacts?facet=client-acme'
  expect(await page(owner, catalogue)).toContain(open)
  for (const browser of [colleague, guest]) {
    expect(await page(browser, catalogue)).not.toContain(open)
    expect((await browser.request(path)).status).toBe(404)
  }

  await db.prepare("UPDATE artefacts SET internal_access = 'manager' WHERE slug = 'internal'").run()
  expect(await page(colleague, catalogue)).toContain(open)
  expect(await listed(colleague)).toEqual(['open', 'shared'])
  const html = await page(colleague, path)
  expect(html).toContain(text.unseen(1))
  expect(html).not.toContain('private-one')
  // Neither what the client does not read, nor what the folder no longer lists, is counted.
  await db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = 'other-client'").run()
  expect(await page(colleague, path)).toContain(text.unseen(1))
  await db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = 'shared'").run()
  expect(await page(colleague, path)).toContain(text.unseen(2))
})

it('starts again when the folder changes client between two pages', async () => {
  const { owner, publish, link, others } = await folder()
  for (let at = 0; at < 60; at++) await publish(`more-${at}`, ['client-acme'], true)
  const next = /href="(\/folders\/preview\?facet=client-acme&amp;cursor=[^"]+)"/.exec(
    await page(owner, path),
  )?.[1]
  if (!next) throw new Error('Expected a second page')
  const second = next.replaceAll('&amp;', '&')
  expect((await rows(await page(owner, second))).length).toBeGreaterThan(0)
  await link(others.groupId)
  const restarted = await page(owner, second)
  expect(await rows(restarted)).toEqual([])
  expect(restarted).toContain('href="/folders/preview?facet=client-acme"')
  expect(await listed(owner)).toEqual(['other-client', 'open'])
})

it('explains a folder without a client group, or with an archived one', async () => {
  const { owner, partners, link } = await folder()
  await link(null)
  const unlinked = await page(owner, path)
  for (const said of [labels.noGroup, text.leave]) expect(unlinked).toContain(said)
  expect(unlinked).not.toContain(labels.setGroup)
  await link(partners.groupId)
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(partners.groupId).run()
  expect(await page(owner, path)).toContain(labels.closedGroup)
  expect((await owner.request('/folders/preview?facet=client-unknown')).status).toBe(404)
})
