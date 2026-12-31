import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { identity } from './groups-helpers'
import {
  admin,
  type Browser,
  documentPage,
  flashNavigation,
  formValue,
  type Handle,
  location,
  navigation,
  provider,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db } = env as typeof env & Pick<Env, 'DB'>
const files = [{ path: 'index.html', content: '<p>Synthetic</p>' }]
const list = '/admin/restricted'

// One instance whose setting changes under the same sessions and tokens.
async function instance() {
  let current: Handle
  const send: Handle = (path, init) => current(path, init)
  const require = (on: boolean, locale = 'en') => {
    current = runtime({
      ADMIN_EMAILS: identity(admin).userinfo.email,
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, hostedDomains: ['example.com'] }]),
      LOCALE: locale,
      ...(on && { REQUIRE_INTERNAL_ACCESS: 'true' }),
    })
  }
  require(false)
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, identity(admin))
  const member = await idp.signedIn(send, 'member', identity('member'))
  return { require, owner, member, tools: forgeTools(send, await apiAccess(owner)) }
}

const level = (slug: string) =>
  db
    .prepare('SELECT internal_access FROM artefacts WHERE slug = ?')
    .bind(slug)
    .first<string>('internal_access')

async function html(browser: Browser, path: string) {
  const response = await browser.request(path, { headers: navigation })
  expect(response.status, path).toBe(200)
  return response.text()
}

it('refuses to restrict a document through MCP, and leaves restricted ones as they are', async () => {
  const { require, tools } = await instance()
  const none = { internalAccess: 'none' }
  await tools('publish', { slug: 'before', mode: 'replace', files, audience: none })
  await tools('publish', { slug: 'open', mode: 'replace', files })
  require(true)
  const refusal = {
    error: 'invalid_input',
    message: expect.stringContaining('internal access cannot be none'),
    explanation: {
      en: expect.stringContaining('stays open to internal members'),
      fr: expect.stringContaining('reste ouvert aux membres internes'),
    },
  }
  expect(await tools('publish', { slug: 'new', mode: 'replace', files, audience: none })).toEqual(refusal)
  expect(await tools('publish', { slug: 'open', mode: 'replace', files, audience: none })).toEqual(refusal)
  expect(await tools('set_audience', { slug: 'open', ...none })).toEqual(refusal)
  expect(await level('new')).toBeNull()
  expect(await level('open')).toBe('editor')

  // Neither a new version nor another change of the audience opens a restricted document.
  expect(await tools('publish', { slug: 'before', mode: 'replace', files })).toMatchObject({ revision: 2 })
  expect(await tools('set_audience', { slug: 'before', groups: [] })).toMatchObject(none)
  expect(await tools('set_visibility', { slug: 'before', visibility: 'public' })).toMatchObject({
    visibility: 'public',
  })
  expect(await level('before')).toBe('none')
  expect(await tools('set_audience', { slug: 'before', internalAccess: 'reader' })).toMatchObject({
    internalAccess: 'reader',
  })
  expect(await tools('set_audience', { slug: 'before', ...none })).toEqual(refusal)
})

it('offers no private choice, and keeps a restricted document restricted when another setting is saved', async () => {
  const { require, owner, tools } = await instance()
  await tools('publish', {
    slug: 'plan',
    mode: 'replace',
    files,
    audience: { internalAccess: 'none' },
  })
  await tools('publish', { slug: 'open', mode: 'replace', files })
  const choices = async (path: string, name: string) => {
    const select = new RegExp(`<select name="${name}"[^>]*>(.*?)</select>`, 's').exec(await html(owner, path))
    return Array.from(select?.[1].matchAll(/value="([^"]*)"[^>]*>([^<]*)</g) ?? [], ([, value, label]) => [
      value,
      label.replace(/ \(.*/, ''),
    ])
  }
  const levels = [
    ['reader', 'Reader'],
    ['editor', 'Editor'],
    ['manager', 'Manager'],
  ]
  expect(await choices('/artefacts', 'visibility')).toContainEqual(['private', 'Private'])
  expect(await choices(documentPage('open', 'share'), 'internalAccess')).toEqual([
    ['none', 'None'],
    ...levels,
  ])
  require(true)
  expect((await choices('/artefacts', 'visibility')).map(([value]) => value)).not.toContain('private')
  // Addresses saved before the setting, of the first page or a later one, still open the catalogue.
  for (const saved of ['', '&cursor=saved'])
    expect(await html(owner, `/artefacts?visibility=private${saved}`)).toContain('href="/view/open"')
  for (const open of ['/view/open?_forge_room=1&panel=share']) {
    expect(await choices(open, 'visibility')).toEqual([
      ['private', 'Not public'],
      ['public', 'Public'],
    ])
    expect(await choices(open, 'internalAccess')).toEqual(levels)
    // Beside the title too, a document open inside is Internal, never Private.
    const shown = await html(owner, open)
    expect(shown).toContain('forge-badge--internal">Internal')
    expect(shown).not.toContain('forge-badge--private')
  }
  expect(await choices('/view/plan?_forge_room=1&panel=share', 'internalAccess')).toEqual([
    ['', 'Restricted · choose a level to open it'],
    ...levels,
  ])
  const form = {
    action: 'access',
    artefactId: formValue(await html(owner, documentPage('plan', 'share')), 'artefactId'),
  }
  const stored = () =>
    db.prepare("SELECT visibility, internal_access FROM artefacts WHERE slug = 'plan'").first()
  await owner.post('/artefacts/plan', { ...form, visibility: 'public' })
  expect(await stored()).toEqual({ visibility: 'public', internal_access: 'none' })
  await owner.post('/artefacts/plan', { ...form, internalAccess: '' })
  expect(await stored()).toEqual({ visibility: 'public', internal_access: 'none' })
  await owner.post('/artefacts/plan', { ...form, internalAccess: 'reader' })
  expect(await level('plan')).toBe('reader')
})

it('explains the refusal in Manage and lists the restricted documents to administrators', async () => {
  const { require, owner, member, tools } = await instance()
  const audience = { internalAccess: 'none' }
  await tools('publish', { slug: 'plan', title: 'Old plan', mode: 'replace', files, audience })
  await tools('publish', { slug: 'open', title: 'Open notes', mode: 'replace', files })
  expect((await owner.request(list)).status).toBe(404)
  expect(await html(owner, '/admin')).not.toContain(list)

  require(true)
  expect((await member.request(list)).status).toBe(403)
  expect(await html(owner, '/admin')).toMatch(
    /<a href="\/admin\/restricted">Restricted documents<\/a><span[^>]*>Documents: 1<\/span>/,
  )
  const listed = await html(owner, list)
  expect(listed).toContain('<a href="/view/plan?panel=share">Old plan</a>')
  expect(listed).not.toContain('Open notes')

  for (const [locale, notice] of [
    ['en', 'Every document here stays open to internal members.'],
    ['fr', 'Ici, chaque document reste ouvert aux membres internes.'],
  ]) {
    require(true, locale)
    const artefactId = formValue(await html(owner, documentPage('open', 'share')), 'artefactId')
    // A page opened before the setting was turned on still offers the old choice.
    const response = await owner.post('/artefacts/open', {
      action: 'access',
      internalAccess: 'none',
      artefactId,
    })
    const page = await owner.request(location(response), { headers: flashNavigation })
    expect(await page.text()).toContain(notice)
  }
  expect(await level('open')).toBe('editor')
})
