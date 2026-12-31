import { describe, expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import { deleteArtefact } from '../src/core/artefacts'
import type { Locale } from '../src/i18n'
import { grantField, grantValue } from '../src/manage/ui/delegated-access-form'
import { db, inheriting } from './actor-projection-helpers'
import { type DocumentSeed, delegatedActor, delegatedDocument, deletion } from './delegated-documents'
import { type Facts, instance, replying, type Sent } from './delegated-examples-harness'
import { audits, runtime, setupDelegatedOperations, signedIn, visit } from './delegated-operation-harness'
import { documentPage, setupStorage } from './http'
import { setupOidc } from './oidc'

// What Manage shows and accepts in a delegated installation, where internal access is the rank each person
// currently holds in the document's context. The writes themselves are decided by the core.
setupStorage()
setupOidc()
setupDelegatedOperations()

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const powers = { target_internal: true, open_identified: true, open_anonymous: true }
const administration = { global: true, scopes: [] }

const copy = {
  en: {
    rule: 'Internal people have the role they currently hold in the document’s context.',
    rank: 'Your role',
    reader: 'Reader',
    level: 'Internal access',
    refused: 'Internal access cannot be set on a document here',
  },
  fr: {
    rule: 'Les personnes internes ont le rôle qu’elles détiennent actuellement dans le contexte du document.',
    rank: 'Votre rôle',
    reader: 'Lecteur',
    level: 'Accès interne',
    refused: 'L’accès interne ne se règle pas sur un document ici',
  },
}

const stored = async () =>
  (
    await db.batch([
      db.prepare('SELECT * FROM artefacts ORDER BY rowid'),
      db.prepare('SELECT * FROM artefact_grants ORDER BY rowid'),
      db.prepare('SELECT * FROM share_links ORDER BY rowid'),
    ])
  ).map(({ results }) => results)
const artefact = (slug: string) =>
  db
    .prepare('SELECT visibility, deleted_at FROM artefacts WHERE slug = ?')
    .bind(slug)
    .first<{ visibility: string; deleted_at: number | null }>()

// The application and a browser signed in to it, in one language.
async function browser(locale: Locale = 'en') {
  const session = await signedIn('member-1', 'user-1')
  const app: { facts: Partial<Facts> } = { facts: {} }
  const empty = {
    status: 'active',
    affiliation: 'internal',
    administration: { global: false, scopes: [] },
    groups: [],
    contexts: [],
  }
  const group = {
    ref: 'grp-team',
    discoverable: true,
    active: true,
    eligible: true,
    label: 'Team',
    kind: 'team',
    affiliation: 'internal',
  }
  const { target, sent } = replying(({ path, body }: Sent) => {
    if (!path.endsWith('/groups')) return { body: { ...body, facts: { ...empty, ...app.facts } } }
    const { search, describe: refs, ...echo } = body as Record<string, unknown>
    if (refs) return { body: { ...body, groups: (refs as string[]).map(() => group) } }
    return { body: { ...echo, groups: [group], next_cursor: null } }
  })
  const localized: Runtime = { ...target, config: { ...target.config, locale } }
  const read = async (response: Response) => ({
    status: response.status,
    html: await response.text(),
  })
  const get = async (path: string) => read(await visit(session, path, {}, localized))
  const post = async (path: string, fields: [string, string][]) =>
    read(await visit(session, path, { method: 'POST', body: new URLSearchParams(fields) }, localized))
  // Submits the form of a page that carries `action`, as a browser does, with some of its choices replaced.
  const submit = async (html: string, action: string, choices: [string, string][] = []) => {
    const form = html
      .match(/<form[^>]*>[\s\S]*?<\/form>/g)
      ?.find((text) => text.includes(`value="${action}"`))
    if (!form) throw new Error(`No form for ${action}`)
    const decode = (value: string) => value.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
    const replaced = new Set(choices.map(([name]) => name))
    const fields: [string, string][] = []
    for (const [input] of form.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
      const name = /name="([^"]*)"/.exec(input)?.[1] ?? ''
      if (!replaced.has(name)) fields.push([name, decode(/value="([^"]*)"/.exec(input)?.[1] ?? '')])
    }
    for (const [, name, options] of form.matchAll(/<select name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) {
      const option =
        /<option value="([^"]*)" selected/.exec(options) ?? /<option value="([^"]*)"/.exec(options)
      if (!replaced.has(name)) fields.push([name, decode(option?.[1] ?? '')])
    }
    const path = /action="([^"]*)"/.exec(form)?.[1] ?? ''
    return post(path, [...fields, ...choices, ['action', action]])
  }
  return { app, sent, get, post, submit }
}
const fact = (html: string, label: string) => new RegExp(`<dt>${label}</dt><dd>(\\w+)`).exec(html)?.[1]
const field = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1]
// The choices of a creation form: each reference, and whether it is preselected.
const radios = (html: string) =>
  Array.from(html.matchAll(/<input[^>]*type="radio"[^>]*>/g), ([input]) => [
    /value="([^"]*)"/.exec(input)?.[1],
    input.includes('checked'),
  ])
// A document of the signed-in person, who inherits less than ownership gives them.
const mine = (grants: DocumentSeed['grants'] = []) =>
  delegatedDocument({ slug: 'field-notes', context: a, owner: 'user-1', grants })
// With a group already, its page offers to see and change the groups.
const shared = () => mine([{ reference: 'grp-team', affiliation: 'internal', access: 'reader' }])
const reading = inheriting(a, { inherited_rank: 'reader', create: true, ...powers })

it.each([
  ['en', 'Groups', 'no groups', 'one of the powers needed to create or restore one'],
  ['fr', 'Groupes', 'sans groupe', 'l’un des pouvoirs exigés pour en créer ou en restaurer un'],
] as const)(
  'claims only what it checked or what the person holds (%s)',
  async (locale, label, none, power) => {
    const team = [{ reference: 'grp-team', affiliation: 'internal', access: 'reader' }] as const
    await delegatedDocument({ slug: 'field-notes', context: a, owner: 'user-2', grants: [...team] })
    const { app, get } = await browser(locale)
    // A Reader through a group, who may open the context internally but may not create in it.
    app.facts = {
      groups: ['grp-team'],
      contexts: [inheriting(a, { inherited_rank: 'none', create: false, ...powers })],
    }
    const detail = (await get(documentPage('field-notes'))).html
    expect(detail).toContain(`>${label}</span>`)
    expect(detail).not.toContain(none)
    expect(detail).toContain(power)
    const connect = (await get('/connect')).html
    expect(connect).toContain('list_artefacts')
    expect(connect).not.toContain('whoami')
  },
)

it.each(['en', 'fr'] as const)('asks for and shows no collective level (%s)', async (locale) => {
  await shared()
  const { app, get, post, submit } = await browser(locale)
  app.facts = { contexts: [reading] }
  const words = copy[locale]
  const without = (html: string) => {
    expect(html).toContain(words.rule)
    expect(html).not.toContain(words.level)
    expect(html).not.toContain('name="internalAccess"')
    expect(html).not.toContain('name="fromInternalAccess"')
  }

  const detail = (await get(documentPage('field-notes'))).html
  without(detail)
  expect(fact(detail, words.rank)).toBe(words.reader)

  const editor = (await submit(detail, 'review-groups')).html
  without(editor)
  expect(editor).toContain('name="visibility"')
  const review = (await submit(editor, 'review-access', [['visibility', 'public']])).html
  without(review)
  expect((await submit(review, 'access')).status).toBe(303)
  expect((await artefact('field-notes'))?.visibility).toBe('public')

  without((await post('/create', [['context', a]])).html)
})

it.each([
  { locale: 'en', action: 'access', level: 'none', grant: false },
  { locale: 'fr', action: 'access', level: 'editor', grant: true },
  { locale: 'en', action: 'access', level: '', grant: false },
  { locale: 'fr', action: 'review-access', level: 'none', grant: true },
] as const)(
  'refuses a whole $action naming the level "$level" ($locale), and says why',
  async ({ locale, action, level, grant }) => {
    const id = await shared()
    const { app, sent, get, post, submit } = await browser(locale)
    app.facts = { contexts: [reading] }
    const editor = (await submit((await get(documentPage('field-notes'))).html, 'review-groups')).html
    const before = await stored()
    sent.length = 0
    // The write goes to the document's page; its review is a step under it.
    const path = action === 'access' ? '/artefacts/field-notes' : '/artefacts/field-notes/access'
    const refused = await post(path, [
      ['action', action],
      ['artefactId', id],
      ['visibility', 'public'],
      ['internalAccess', level],
      ['shareLink', 'create'],
      ...(grant
        ? ([
            [grantField, grantValue('grp-team', 'editor')],
            ['presentation', field(editor, 'presentation') ?? ''],
          ] as [string, string][])
        : []),
    ])
    expect(refused.status).toBe(400)
    expect(refused.html).toContain(copy[locale].refused)
    expect(await stored()).toEqual(before)
    // Refused before any group is looked up.
    expect(sent.map(({ path }) => path.split('/').at(-1))).not.toContain('groups')
  },
)

it('takes a document private, or leaves it as it is, without the power to open it internally', async () => {
  const id = await delegatedDocument({
    slug: 'field-notes',
    context: a,
    owner: 'user-1',
    visibility: 'public',
  })
  const { app, get, post, submit } = await browser()
  app.facts = { contexts: [inheriting(a, { inherited_rank: 'manager' })] }
  const detail = (await get(documentPage('field-notes'))).html
  const review = (await submit(detail, 'review-access', [['visibility', 'private']])).html
  expect((await submit(review, 'access')).status).toBe(303)
  expect((await artefact('field-notes'))?.visibility).toBe('private')
  const before = await stored()
  for (const visibility of ['', 'private']) {
    const same = await post('/artefacts/field-notes', [
      ['action', 'access'],
      ['artefactId', id],
      ['visibility', visibility],
    ])
    expect(same.status).toBe(303)
  }
  expect(await stored()).toEqual(before)
})

describe('preparing a creation in a context the person cannot open internally', () => {
  const refusal = 'you do not have the power to open it to them'

  it('refuses it and leaves every creatable context to choose, none selected', async () => {
    const { app, get, post } = await browser()
    app.facts = {
      contexts: [inheriting(a, { create: true }), inheriting(b, { create: true, target_internal: true })],
    }
    const before = await stored()
    const refused = await post('/create', [['context', a]])
    expect(refused.status).toBe(403)
    expect(refused.html).toContain(refusal)
    expect(radios(refused.html)).toEqual([
      [a, false],
      [b, false],
    ])
    expect((await audits()).at(-1)?.detail).toMatchObject({
      operation: 'manage.prepare_creation',
      outcome: 'denied',
    })
    expect(await stored()).toEqual(before)
    expect((await post('/create', [['context', b]])).status).toBe(200)
    expect((await get('/create')).html).not.toContain(refusal)
  })

  it('selects nothing after refusing the only unit', async () => {
    const { app, get, post } = await browser()
    app.facts = { contexts: [inheriting(a, { create: true })] }
    expect(radios((await get('/create')).html)).toEqual([[a, true]])
    const refused = await post('/create', [['context', a]])
    expect(refused.status).toBe(403)
    expect(radios(refused.html)).toEqual([[a, false]])
  })
})

it('says what a restore brings back, and refuses it without the power to open internally', async () => {
  const id = await delegatedDocument({ slug: 'gone', context: a, owner: 'user-9' })
  const admin = await delegatedActor('user-1', { administration }, instance)
  await deleteArtefact(runtime, admin, 'gone', id)
  const { app, get, submit } = await browser()
  app.facts = { administration, contexts: [inheriting(a, { ...powers, target_internal: false })] }
  const trash = (await get('/admin/deleted')).html
  expect(trash).toContain('Restoring brings back: Access inherited from its context.')
  expect(trash).toContain('You do not have the power to open all of this access in this context')
  expect(trash).not.toContain('Internal access')
  const deleted = await deletion(id)
  expect((await submit(trash, 'restore')).status).toBe(403)
  expect(await deletion(id)).toBe(deleted)

  app.facts = { administration, contexts: [inheriting(a, powers)] }
  const allowed = (await get('/admin/deleted')).html
  expect(allowed).not.toContain('the restore will be refused')
  expect((await submit(allowed, 'restore')).status).toBe(303)
  expect(await deletion(id)).toBeNull()

  // A document that opted out comes back to its owner and the administrators alone, without that power.
  await db.prepare('UPDATE artefacts SET inherits_access = 0').run()
  await deleteArtefact(runtime, admin, 'gone', id)
  app.facts = { administration, contexts: [inheriting(a)] }
  const closed = (await get('/admin/deleted')).html
  expect(closed).toContain('Once restored, only its owner and the administrators can open it.')
  expect(closed).not.toContain('Restoring brings back')
  expect((await submit(closed, 'restore')).status).toBe(303)
  expect(await deletion(id)).toBeNull()
})

it('never calls a document internal or private where its context still opens it', async () => {
  await mine()
  const { app, get } = await browser()
  app.facts = { contexts: [reading] }
  const catalogue = (await get('/artefacts')).html
  expect(catalogue).toContain('Not public, no groups')
  expect(catalogue).not.toContain('value="internal"')
  expect((await get('/artefacts?visibility=internal')).status).toBe(400)
  expect((await get('/artefacts?visibility=private')).html).toContain('field-notes')
  // The first page an assistant is told to publish names no level, which would be refused.
  const connect = (await get('/connect')).html
  expect(connect).toContain('Do not set an internal access level')
  expect(connect).not.toContain('internal Editor access')
})
