import { env } from 'cloudflare:test'
import { expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { cards, heading, library, sidebar, slugs } from './folders-helpers'
import { createGroup, groupFixture, page } from './groups-helpers'
import { type Browser, location, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>

const path = '/admin/folders'
const none = { expectedName: '', expectedGroup: '' }
const save = (owner: Browser, tag: string, name: string, fields: Record<string, string> = {}) =>
  owner.post(path, { action: 'save', tag, name, group: '', ...none, ...fields })
const stored = async () =>
  (await db.prepare('SELECT * FROM catalogue_folders ORDER BY tag').all<Record<string, unknown>>()).results
const notice = async (owner: Browser, response: Response) => {
  expect(response.status).toBe(303)
  return page(owner, location(response))
}

it('shows one name everywhere, and an empty or hidden folder to members only', async () => {
  const { publish, owner, guest, colleague, partners } = await library()
  await publish('acme-shared', ['client-acme'], true)
  await publish('beta-internal', ['client-beta'])
  await publish('gamma-internal', ['client-gamma'])
  expect(await notice(owner, await save(owner, 'client-acme', 'Zeta & Partners'))).toContain('Folder saved.')
  // The client's group is recorded and opens nothing.
  await save(owner, 'client-beta', 'Beta Holding', { group: partners.groupId })
  await save(owner, 'client-delta', 'Delta Works', { group: partners.groupId })

  const team = await page(colleague, '/artefacts')
  expect(cards(team)).toEqual([
    { href: '/artefacts?facet=client-beta', text: 'Beta Holding 1 document', cover: undefined },
    { href: '/artefacts?facet=client-delta', text: 'Delta Works Empty', cover: undefined },
    { href: '/artefacts?facet=client-gamma', text: 'gamma 1 document', cover: undefined },
    { href: '/artefacts?facet=client-acme', text: 'Zeta &amp; Partners 1 document', cover: undefined },
  ])
  expect(sidebar(team)).toEqual(cards(team).map(({ href }) => href))
  const opened = await page(colleague, '/artefacts?facet=client-delta')
  expect(heading(opened)).toBe('Delta Works')
  expect(opened).toMatch(/<title>Delta Works\b/)
  expect(opened).toContain('This folder is empty')
  // Only the sidebar, rendered twice, still names another folder.
  expect(opened.match(/Beta Holding/g)).toHaveLength(2)

  const external = await page(guest, '/artefacts')
  expect(cards(external)).toEqual([
    { href: '/artefacts?facet=client-acme', text: 'Zeta &amp; Partners 1 document', cover: undefined },
  ])
  const [hidden, empty, missing] = await Promise.all(
    ['client-beta', 'client-delta', 'client-nobody'].map(async (tag) =>
      (await page(guest, `/artefacts?facet=${tag}`)).replaceAll(tag, 'TAG'),
    ),
  )
  expect(heading(hidden)).toBe('Unavailable folder')
  expect([empty, hidden]).toEqual([missing, missing])
  for (const html of [external, hidden, empty]) expect(html).not.toMatch(/Beta Holding|Delta Works/)
})

it('names the folder on a document, and keeps its value in the form', async () => {
  const { publish, owner, guest, colleague } = await library()
  await publish('acme-shared', ['client-acme', 'type-brief'], true)
  await publish('beta-internal', ['client-beta'])
  await save(owner, 'client-acme', 'Zeta Works')
  await save(owner, 'client-beta', 'Beta Holding')
  for (const browser of [colleague, guest]) {
    expect(await page(browser, '/artefacts?q=acme-shared')).toContain('Zeta Works · brief')
    const details = await page(browser, '/view/acme-shared?_forge_room=1&panel=details')
    expect(details).toContain('<dd>Zeta Works</dd>')
    expect(details).not.toContain('Beta Holding')
  }
  // Another folder's tag value can equal this name, so each choice of the form also shows its own.
  await publish('works', ['client-zeta-works'])
  await save(owner, 'client-beta', 'zeta-works', { expectedName: 'Beta Holding' })
  const fields = await page(owner, '/view/acme-shared?_forge_room=1&panel=details')
  const menu = /<select name="value">.*?<\/select>/s.exec(fields)?.[0] ?? ''
  const choices = Array.from(
    menu.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)/g),
    ([, ...choice]) => choice,
  )
  expect(choices).toEqual([
    ['acme', 'Zeta Works · acme'],
    ['zeta-works', 'zeta-works'],
    ['beta', 'zeta-works · beta'],
  ])
})

it('gives an external reader no name for a tag that left their document during the request', async () => {
  const { publish, owner, guest } = await library()
  await publish('acme-shared', ['client-acme'], true)
  await save(owner, 'client-acme', 'Secret Client')
  const prepare = db.prepare.bind(db)
  let changed = false
  const spy = vi.spyOn(Object.getPrototypeOf(db), 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql as string)
    if (!(sql as string).startsWith('SELECT f.tag, f.name')) return statement
    const bind = statement.bind.bind(statement)
    statement.bind = (...values) => {
      const bound = bind(...values)
      const all = bound.all.bind(bound)
      bound.all = (async () => {
        changed = true
        await prepare("DELETE FROM artefact_tags WHERE tag = 'client-acme'").run()
        return all()
      }) as typeof bound.all
      return bound
    }
    return statement
  })
  const details = await page(guest, '/view/acme-shared?_forge_room=1&panel=details').finally(() =>
    spy.mockRestore(),
  )
  expect(changed).toBe(true)
  expect(details).not.toContain('Secret Client')
})

it('lists in the archive only the folders it holds, and names the one that is open', async () => {
  const { publish, owner, guest, colleague } = await library()
  await publish('acme-old', ['client-acme'])
  await db.prepare('UPDATE artefacts SET archived_at = 1').run()
  await save(owner, 'client-acme', 'Acme')
  await save(owner, 'client-delta', 'Delta Works')
  const archive = await page(colleague, '/artefacts?archived=1')
  expect(cards(archive)).toMatchObject([{ text: 'Acme 1 document' }])
  expect(archive).not.toContain('Delta Works')
  const delta = '/artefacts?archived=1&facet=client-delta'
  expect(heading(await page(colleague, delta))).toBe('Delta Works')
  expect(heading(await page(guest, delta))).toBe('Unavailable folder')
  expect(cards(await page(colleague, '/artefacts'))).toMatchObject([
    { text: 'Acme Empty' },
    { text: 'Delta Works Empty' },
  ])
})

it('renames a folder without touching its tag or documents, and never overwrites a newer change', async () => {
  const { publish, owner, colleague, partners } = await library()
  await publish('acme-one', ['client-acme'])
  const documents = async () => slugs(await page(colleague, '/artefacts?facet=client-acme'))
  const name = async () => heading(await page(colleague, '/artefacts?facet=client-acme'))
  await save(owner, 'client-acme', 'Acme', { group: partners.groupId })
  const seen = { expectedName: 'Acme', expectedGroup: partners.groupId }
  await save(owner, 'client-acme', '  Acme Europe ', { ...seen, group: partners.groupId })
  expect(await name()).toBe('Acme Europe')
  expect(await documents()).toEqual(['acme-one'])

  // Three stale pages: one still shows the first name, one no name, one another group.
  const before = await stored()
  const late = [
    save(owner, 'client-acme', 'Late', seen),
    save(owner, 'client-acme', 'Late'),
    owner.post(path, {
      action: 'remove',
      tag: 'client-acme',
      expectedName: 'Acme Europe',
      expectedGroup: '',
    }),
  ]
  for (const response of await Promise.all(late))
    expect(await notice(owner, response)).toContain('The change conflicts with the current state')
  expect(await stored()).toEqual(before)

  await owner.post(path, {
    action: 'remove',
    tag: 'client-acme',
    expectedName: 'Acme Europe',
    expectedGroup: partners.groupId,
  })
  expect(await name()).toBe('acme')
  expect(await documents()).toEqual(['acme-one'])
  const { results } = await db
    .prepare("SELECT action, detail_json FROM audit_log WHERE action LIKE 'folder.%' ORDER BY rowid")
    .all<{ action: string; detail_json: string }>()
  expect(results.map(({ action, detail_json }) => [action, JSON.parse(detail_json).name])).toEqual([
    ['folder.set', 'Acme'],
    ['folder.set', 'Acme Europe'],
    ['folder.remove', undefined],
  ])
})

it('keeps a folder whose group is archived or deleted, and accepts only active external groups', async () => {
  const { owner, colleague, partners } = await library()
  await save(owner, 'client-acme', 'Acme', { group: partners.groupId })
  await db.prepare("UPDATE groups SET status = 'archived' WHERE id = ?").bind(partners.groupId).run()
  expect(await page(owner, path)).toContain('Partner team · partners (archived)')
  const seen = { expectedName: 'Acme', expectedGroup: partners.groupId }
  await save(owner, 'client-acme', 'Acme Europe', { ...seen, group: partners.groupId })
  for (const group of [partners.groupId, crypto.randomUUID()])
    expect(await notice(owner, await save(owner, 'client-beta', 'Beta', { group }))).toContain(
      'The change conflicts',
    )
  expect((await stored()).map(({ tag, name, group_id }) => [tag, name, group_id])).toEqual([
    ['client-acme', 'Acme Europe', partners.groupId],
  ])
  await db.prepare('DELETE FROM groups WHERE id = ?').bind(partners.groupId).run()
  expect(cards(await page(colleague, '/artefacts'))).toMatchObject([{ text: 'Acme Europe Empty' }])
})

it('tells apart two groups that have the same name', async () => {
  const { owner, partners } = await library()
  const twin = await createGroup(owner, 'other-partners', 'Partner team')
  await save(owner, 'client-acme', 'Acme', { group: twin.groupId })
  const html = await page(owner, path)
  const options = Array.from(
    html.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)/g),
    ([, id, text]) => `${id} ${text}`,
  )
  expect(new Set(options)).toEqual(
    new Set([`${partners.groupId} Partner team · partners`, `${twin.groupId} Partner team · other-partners`]),
  )
  expect(html).toContain('<td class="forge-col--folded">Partner team · other-partners</td>')
})

it('names in a removal the same folder name that it sends', async () => {
  const { owner, publish } = await library()
  await publish('acme-one', ['client-acme'])
  await save(owner, 'client-acme', 'Acme')
  // A rename lands between the two reads of the page: after the folders, before their settings.
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(Object.getPrototypeOf(db), 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql as string)
    if (!(sql as string).startsWith('SELECT f.tag, f.name')) return statement
    const bind = statement.bind.bind(statement)
    statement.bind = (...values) => {
      const bound = bind(...values)
      const all = bound.all.bind(bound)
      bound.all = (async () => {
        await prepare("UPDATE catalogue_folders SET name = 'Acme Europe'").run()
        return all()
      }) as typeof bound.all
      return bound
    }
    return statement
  })
  const html = await page(owner, path).finally(() => spy.mockRestore())
  const removal = /role="alertdialog".*?<\/form>/s.exec(html)?.[0]
  const sent = /name="expectedName" value="([^"]*)"/.exec(removal ?? '')?.[1]
  expect(sent).toBe('Acme Europe')
  expect(removal).toContain(`Remove the name “${sent}” from client-acme?`)
})

it('belongs to administrators and to instances with folders', async () => {
  const { owner, guest, colleague } = await library()
  expect(await page(owner, '/admin')).toContain('href="/admin/folders"')
  for (const browser of [guest, colleague]) {
    expect((await browser.request(path)).status).toBe(403)
    expect((await save(browser, 'client-acme', 'Acme')).status).toBe(403)
  }
  // Another family, the bare prefix and a value that no document can carry are not folders.
  for (const tag of ['type-report', 'client-', 'client-A'])
    expect(await notice(owner, await save(owner, tag, 'Name'))).toContain('The action has invalid values')
  expect((await save(owner, 'client-acme', ' ')).status).toBe(400)
  expect(await stored()).toEqual([])
})

it('does not exist without a family of folders', async () => {
  const { owner } = await groupFixture()
  expect((await owner.request(path)).status).toBe(404)
  expect((await save(owner, 'client-acme', 'Acme')).status).toBe(404)
  expect(await page(owner, '/admin')).not.toContain(path)
})
