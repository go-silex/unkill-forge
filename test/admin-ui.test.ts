import { env } from 'cloudflare:test'
import { createHash } from 'node:crypto'
import { base64url } from 'jose'
import { expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { hashSecret } from '../src/core'
import { deletedRetentionMs } from '../src/core/artefacts'
import { catalogueCountLimit } from '../src/core/catalogue-search'
import { createOwnToken, revokeOwnToken } from '../src/core/own-tokens'
import { absoluteTime, time } from '../src/dates'
import { Action, Avatar } from '../src/manage/ui/page'
import { addMember, createGroup, groupChange, groupFixture, identity } from './groups-helpers'
import {
  admin,
  Browser,
  botTokenContext,
  createdBotId,
  documentPage,
  expectEntryBody,
  flashNavigation,
  formValue,
  type Handle,
  listedId,
  location,
  manage,
  mcpCall,
  navigation,
  provider,
  read,
  runtime,
  setupStorage,
  whoami,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
const { DB: db, BLOBS: blobs } = env as typeof env & Pick<Env, 'DB' | 'BLOBS'>
const slug = 'quarterly'
const detail = `/artefacts/${slug}`
const room = documentPage(slug)
const deleted = '/admin/deleted'
const redirects = '/admin/redirects'
const tokens = '/tokens'
const members = '/admin/members'
const bots = '/admin/bots'
const tokenPattern = /<code>(fgt_[A-Za-z0-9_-]{43})<\/code>/

async function post(browser: Browser, path: string, values: Record<string, string>) {
  const response = await browser.post(path, values)
  expect(response.status).toBe(303)
  const destination = location(response)
  expect(destination.origin).toBe(manage)
  expect(destination.href).not.toMatch(/fgt_|\/invite\/|\/s\//)
  const page = await browser.request(destination, { headers: flashNavigation })
  expect(page.status).toBe(200)
  return page.text()
}

async function html(browser: Browser, path: string | URL, status = 200) {
  const response = await browser.request(path)
  expect(response.status).toBe(status)
  return response.text()
}

async function artefactId(browser: Browser, path = room) {
  return formValue(await html(browser, path), 'artefactId')
}

function sheets(document: string) {
  const panels = Array.from(
    document.matchAll(
      /<div id="(forge-sheet-[a-z0-9_-]+)" class="forge-sheet"([^>]*)>(.*?<\/form>)<\/div>/gs,
    ),
    ([, id, attributes, contents]) => {
      expect(attributes).toMatch(/\bpopover(?:="(?:auto)?")?(?=\s|$)/)
      const kind = /role="(alertdialog|dialog)"/.exec(attributes)?.[1]
      expect(kind).toBeDefined()
      expect(attributes).toContain(`aria-labelledby="${id}-title"`)
      if (kind === 'alertdialog' || attributes.includes('aria-describedby')) {
        expect(attributes).toContain(`aria-describedby="${id}-body"`)
        expect(contents).toContain(`<p id="${id}-body" class="forge-sheet__body">`)
      }
      expect(document).toMatch(new RegExp(`<button[^>]*type="button"[^>]*popovertarget="${id}">`))
      expect(contents).toContain(`<h2 id="${id}-title" class="forge-sheet__title">`)
      const match =
        /<form class="forge-sheet__actions" method="post"(?: action="([^"]+)")?>(.*?)<\/form>/s.exec(contents)
      if (!match) throw new Error('Expected a sheet POST form')
      const [, path, form] = match
      expect(form).toMatch(
        new RegExp(
          `<button[^>]*type="button"[^>]*popovertarget="${id}"[^>]*popovertargetaction="hide"[^>]* autofocus`,
        ),
      )
      const action = /<button[^>]*type="submit"[^>]*name="action" value="([^"]+)"/.exec(form)?.[1]
      if (!action) throw new Error('Expected a sheet submit button')
      expect(form).toContain(
        `class="forge-button forge-button--${kind === 'alertdialog' ? 'danger-solid' : 'primary'}"`,
      )
      return { id, contents, path, form, action, kind }
    },
  )
  expect(new Set(panels.map(({ id }) => id)).size).toBe(panels.length)
  return panels
}

function openedSheet(scope: string, label: string, path: string) {
  const opener = Array.from(
    scope.matchAll(/<button type="button"[^>]*popovertarget="([^"]+)"[^>]*>([^<]+)<\/button>/g),
  ).filter(([, , name]) => name === label)
  expect(opener).toHaveLength(1)
  const panel = sheets(scope).find(({ id }) => id === opener[0][1])
  if (!panel) throw new Error(`Missing panel for ${label}`)
  expect(panel.path).toBe(path)
  return { ...panel, path }
}

function directAction(scope: string, action: string, expectedPath: string) {
  const matches = Array.from(
    scope.matchAll(/<form class="forge-action" action="([^"]+)" method="post">(.*?)<\/form>/gs),
  ).filter(([, , form]) => form.includes(`name="action" value="${action}"`))
  expect(matches).toHaveLength(1)
  const [, path, form] = matches[0]
  expect(path).toBe(expectedPath)
  return { path, form, action }
}

async function issueToken(browser: Browser, name: string) {
  const text = await post(browser, tokens, { action: 'create', name })
  const token = tokenPattern.exec(text)?.[1]
  expect(token).toBeDefined()
  if (!token) throw new Error('A new token should appear on the redirect')
  return token
}

async function publish(
  send: Handle,
  token: string,
  name: string,
  title: string,
  count = 1,
  entry = '<h1>Report</h1>',
  entryPath = 'index.html',
) {
  const response = await send('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'publish',
        arguments: {
          slug: name,
          title,
          mode: 'replace',
          files: [
            { path: entryPath, content: entry },
            ...Array.from({ length: count - 1 }, (_, i) => ({
              path: `asset-${i}.txt`,
              content: `Different bytes ${i}`,
            })),
          ],
        },
      },
    }),
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    result: { structuredContent: { revision: expect.any(Number) } },
  })
}

it('refuses every browser mutation without the manage origin and refuses insufficient live roles', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const viewer = await idp.signedIn(send, 'viewer')
  const publisher = await idp.signedIn(send, 'publisher')
  const viewerId = await listedId(owner, members, 'viewer@example.test')
  await post(owner, members, { action: 'affiliation', id: viewerId, affiliation: 'external' })
  const token = await issueToken(owner, 'Fixture token')
  await publish(send, token, slug, 'Quarterly report')
  const selectedId = await artefactId(owner)
  const id = crypto.randomUUID()
  const mutations = [
    [detail, { action: 'restore-revision', revision: '1', artefactId: selectedId }],
    [detail, { action: 'access', visibility: 'public', internalAccess: 'editor', artefactId: selectedId }],
    [detail, { action: 'revoke-all', confirmedCount: '1', artefactId: selectedId }],
    [detail, { action: 'tags', tags: 'internal-review', artefactId: selectedId }],
    [detail, { action: 'create-share', label: 'Test share', artefactId: selectedId }],
    [detail, { action: 'revoke-share', id, artefactId: selectedId }],
    [detail, { action: 'rename', slug: 'modified', artefactId: selectedId }],
    [detail, { action: 'delete', artefactId: selectedId }],
    [tokens, { action: 'create', name: 'Forbidden' }],
    [tokens, { action: 'revoke', id }],
  ] as const
  const adminOnly = [
    [deleted, { action: 'restore', slug, artefactId: selectedId }],
    [deleted, { action: 'purge', slug, id: selectedId }],
    [redirects, { action: 'add', fromPrefix: '/a/alias/', toPrefix: `/a/${slug}/` }],
    [redirects, { action: 'remove', fromPrefix: '/a/alias/', targetId: selectedId, targetPath: '' }],
    [members, { action: 'admit', id, role: 'member', affiliation: 'internal' }],
    [members, { action: 'role', id, role: 'member' }],
    [members, { action: 'affiliation', id, affiliation: 'external' }],
    [members, { action: 'remove', id }],
    [members, { action: 'reinstate', id }],
    [members, { action: 'create-invite', role: 'member', affiliation: 'internal' }],
    [members, { action: 'revoke-invite', id: 'D'.repeat(43) }],
    [bots, { action: 'create', name: 'Forbidden' }],
    [bots, { action: 'token', id, name: 'Forbidden' }],
    [bots, { action: 'revoke', id }],
  ] as const
  for (const [path, values] of [...mutations, ...adminOnly]) {
    expect((await viewer.post(path, values)).status, `external ${path} ${values.action}`).toBe(
      path === detail ? 404 : 403,
    )
    for (const origin of [undefined, read, 'https://unrelated.example']) {
      const response = await owner.request(path, {
        method: 'POST',
        headers: origin ? { origin } : undefined,
        body: new URLSearchParams(values),
      })
      expect(response.status, `${origin} ${path} ${values.action}`).toBe(403)
    }
  }
  for (const [path, values] of adminOnly)
    expect((await publisher.post(path, values)).status, `publisher ${path} ${values.action}`).toBe(403)
  for (const path of ['/admin', deleted, redirects, members, bots]) {
    expect((await viewer.request(path)).status).toBe(403)
    expect((await publisher.request(path)).status).toBe(403)
  }
  const internalEntries = [
    '/connect#first-publish',
    '/artefacts',
    '/artefacts?mine=1',
    '/artefacts?favourites=1',
  ]
  for (const [browser, name, role, expected] of [
    [viewer, 'viewer', /Member.*External/, ['/artefacts', '/artefacts?favourites=1']],
    [publisher, 'publisher', /Member.*Internal/, internalEntries],
    [owner, admin, /Admin.*Internal/, [...internalEntries, '/admin']],
  ] as const) {
    const catalogue = await html(browser, '/artefacts')
    const menus = [...catalogue.matchAll(/<nav class="forge-nav"[^>]*>(.*?)<\/nav>/gs)]
    expect(menus).toHaveLength(2)
    expect(catalogue).toContain('<img class="forge-brand__icon" src="/favicon.svg" alt=""/>')
    expect(catalogue.match(/data-forge-search=""/g)).toHaveLength(1)
    expect(catalogue).not.toContain('class="forge-search"')
    expect(catalogue).not.toContain('forge-nav__pending')
    for (const [, menu] of menus) {
      expect([...menu.matchAll(/href="([^"]+)"/g)].map(([, href]) => href)).toEqual(expected)
      expect(menu.match(/aria-current="page"/g)).toHaveLength(1)
    }
    const openers = [
      ...catalogue.matchAll(
        /<button type="button" class="forge-account__trigger" popovertarget="([^"]+)">(.*?)<\/button>/gs,
      ),
    ]
    const accounts = [
      ...catalogue.matchAll(
        /<div id="([^"]+)" class="forge-account-menu" popover="auto">(.*?)<\/form><\/div><\/div>/gs,
      ),
    ]
    const ids = ['forge-account-menu-drawer', 'forge-account-menu-tray']
    expect(openers.map(([, id]) => id)).toEqual(ids)
    expect(accounts.map(([, id]) => id)).toEqual(ids)
    for (const [, , opener] of openers) {
      expect(opener).toContain(`<span class="forge-account__name" dir="auto">${name}</span>`)
      expect(opener).toMatch(role)
    }
    for (const [, , account] of accounts) {
      expect(account).toContain(`<span class="forge-account__name" dir="auto">${name}</span>`)
      expect(account).toContain(
        `<span class="forge-account-menu__email" dir="auto">${name}@example.test</span>`,
      )
      expect(account).toMatch(role)
      expect(
        [...account.matchAll(/<a class="forge-account-menu__item" href="([^"]+)"/g)].map(([, href]) => href),
      ).toEqual(
        browser === viewer
          ? ['/connect']
          : [...(browser === publisher ? ['/groups'] : []), '/connect', tokens],
      )
      expect(account).toContain(
        '<form action="/logout" method="post"><button class="forge-account-menu__item" type="submit">Sign out</button>',
      )
    }
  }
  const places = /<ul class="forge-places"[^>]*>(.*?)<\/ul>/s.exec(await html(owner, '/admin'))?.[1] ?? ''
  expect(places).not.toContain('forge-badge')
  expect([...places.matchAll(/href="([^"]+)"/g)].map(([, href]) => href)).toEqual([
    members,
    '/groups',
    bots,
    '/admin/owners',
    deleted,
    redirects,
  ])
  const back = '<nav class="forge-breadcrumb" aria-label="Breadcrumb"><a href="/admin">'
  expect(await html(owner, '/groups')).toContain(back)
  expect(await html(publisher, '/groups')).not.toContain(back)
  const pendingId = crypto.randomUUID()
  await db
    .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
    VALUES (?, 'human', 'Dana', 'viewer', 'pending', ?)`)
    .bind(pendingId, Date.now())
    .run()
  const pendingDot =
    /<a class="forge-nav__link" href="\/admin" aria-current="true">(?:(?!<\/a>).)*<span class="forge-nav__pending" role="img" aria-label="Access requests waiting"><\/span><\/a>/gs
  expect((await html(owner, deleted)).match(pendingDot)).toHaveLength(2)
  expect(await html(owner, '/admin')).toContain('Requests waiting: 1')
  expect(await html(publisher, '/artefacts')).not.toContain('forge-nav__pending')
  expect(
    await post(owner, members, { action: 'admit', id: pendingId, role: 'member', affiliation: 'internal' }),
  ).not.toContain('forge-nav__pending')
  expect((await viewer.request(tokens)).status).toBe(403)
  const publisherTokens = await html(publisher, tokens)
  expect(
    publisherTokens.match(/<a class="forge-account-menu__item" href="\/tokens" aria-current="page">/g),
  ).toHaveLength(2)
  const viewerConnect = await html(viewer, '/connect')
  expect(viewerConnect).not.toContain('id="first-publish"')
  expect(await html(publisher, '/connect')).toContain('id="first-publish"')
  const readerCatalogue = await html(viewer, '/artefacts')
  expect(readerCatalogue).toContain('ask the owner for a reading link')
  expect(readerCatalogue).not.toContain('<a href="/connect">Connect an agent</a>')
  expect(
    viewerConnect.match(/<a class="forge-account-menu__item" href="\/connect" aria-current="page">/g),
  ).toHaveLength(2)
  for (const browser of [viewer, publisher]) {
    for (const path of [bots, redirects, deleted]) expect((await browser.request(path)).status).toBe(403)
    expect((await browser.post(bots, { action: 'create', name: 'Denied' })).status).toBe(403)
  }
  expect((await viewer.request(room)).status).toBe(404)
  const publisherDetail = await html(publisher, room)
  expect(publisherDetail).not.toContain('name="key"')
  expect(await html(owner, room)).toContain('name="key"')
  expect(
    (
      await publisher.post(detail, {
        action: 'create-share',
        key: 'supplied-key-1234',
        artefactId: selectedId,
      })
    ).status,
  ).toBe(404)
  expect(await html(owner, room)).toContain('Quarterly report')
  expect(
    (
      await publisher.post(detail, {
        action: 'access',
        visibility: 'public',
        internalAccess: 'editor',
        artefactId: selectedId,
      })
    ).status,
  ).toBe(404)
})

it('omits the account menu email when the identity provider has none', async () => {
  const viewer = await mockProvider().signedIn(runtime(), 'no-email', {
    token: { email: undefined },
    userinfo: { email: undefined },
  })
  const catalogue = await html(viewer, '/artefacts')
  expect(catalogue).toContain('class="forge-account-menu__header"')
  expect(catalogue).toContain('class="forge-account__name" dir="auto">no-email')
  expect(catalogue).not.toContain('forge-account-menu__email')
})

it('serves every Manage shell page in standards mode', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin)
  for (const path of ['/artefacts', '/admin', members, bots, tokens, redirects, deleted, '/connect']) {
    expect((await html(owner, path)).startsWith('<!doctype html><html'), path).toBe(true)
  }
  expect((await html(owner, '/missing-page', 404)).startsWith('<!doctype html><html')).toBe(true)
})

it('shows a personal token exactly once, stores its hash, records use and enforces ownership', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const publisher = await idp.signedIn(send, 'publisher')
  await idp.signedIn(send, 'viewer')
  const viewer = await listedId(owner, members, 'viewer@example.test')
  await post(owner, members, { action: 'affiliation', id: viewer, affiliation: 'external' })
  expect(
    await createOwnToken(db, { id: viewer, generation: 0 }, 'Denied direct issuance', Date.now()),
  ).toBeNull()
  expect(await db.prepare('SELECT id FROM api_tokens WHERE member_id = ?').bind(viewer).first()).toBeNull()
  const member = await listedId(owner, members, 'publisher@example.test')
  const token = await issueToken(publisher, 'Terminal token')
  expect(await html(publisher, tokens)).not.toContain(token)
  expect(await html(owner, tokens)).not.toContain('Terminal token')
  const row = await db
    .prepare('SELECT id, token_hash AS hash, last_used_at AS used FROM api_tokens WHERE member_id = ?')
    .bind(member)
    .first<{ id: string; hash: string; used: number | null }>()
  expect(row).toEqual({ id: expect.any(String), hash: await hashSecret(token), used: null })
  if (!row) throw new Error('Expected a persisted token hash')
  const ownerId = await db
    .prepare('SELECT id FROM members WHERE email = ?')
    .bind(`${admin}@example.test`)
    .first<string>('id')
  if (!ownerId) throw new Error('Expected an authenticated administrator')
  expect(await revokeOwnToken(db, ownerId, row.id, Date.now())).toBe(false)
  expect(await db.prepare('SELECT revoked_at FROM api_tokens WHERE id = ?').bind(row.id).first()).toEqual({
    revoked_at: null,
  })
  expect((await whoami(send, token)).id).toBe(member)
  const used = await db
    .prepare('SELECT last_used_at FROM api_tokens WHERE id = ?')
    .bind(row.id)
    .first<number>('last_used_at')
  if (used === null) throw new Error('Expected a timestamp after using the token')
  const list = await html(publisher, tokens)
  expect(list).toContain(`<time datetime="${new Date(used).toISOString()}"`)
  expect(list).not.toContain(token)
  await post(owner, tokens, { action: 'revoke', id: row.id })
  await post(owner, bots, { action: 'revoke', id: row.id })
  expect((await mcpCall(send, token)).status).toBe(200)
  const revoke = listTokenSheet(list, 'Terminal token')
  expect(formValue(revoke.form, 'id')).toBe(row.id)
  expect(
    await post(publisher, revoke.path, { action: revoke.action, id: formValue(revoke.form, 'id') }),
  ).toContain('Token revoked.')
  expect(await html(publisher, tokens)).toContain('forge-badge--muted">Revoked')
  expect((await mcpCall(send, token)).status).toBe(401)
  const overloaded = await publisher.post(tokens, { action: 'create', name: 'a'.repeat(40_000) })
  expect(overloaded.status).toBe(400)
})

function listTokenSheet(document: string, name: string) {
  const sheet = openedSheet(namedRow(document, `<strong>${name}</strong>`), 'Revoke token', tokens)
  expect(sheet.action).toBe('revoke')
  expect(sheet.contents).toContain(`Revoke “${name}”?`)
  return sheet
}

it('opens separate personal token confirmations and revokes only the submitted row', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  expect(await html(owner, tokens)).toContain('You have no tokens yet.')
  const first = await issueToken(owner, 'Terminal')
  const second = await issueToken(owner, 'Pipeline')
  const document = await html(owner, tokens)
  const create = openedSheet(document, 'Create a token', tokens)
  expect(create.action).toBe('create')
  expect(create.form).toContain('name="name"')
  expect(document).toContain('without a token. <a href="/connect">')
  for (const [name, token] of [
    ['Terminal', first],
    ['Pipeline', second],
  ]) {
    const sheet = listTokenSheet(document, name)
    expect(document).not.toContain(token)
    expect(
      await db
        .prepare('SELECT name FROM api_tokens WHERE id = ? AND token_hash = ?')
        .bind(formValue(sheet.form, 'id'), await hashSecret(token))
        .first('name'),
    ).toBe(name)
  }
  const sheet = listTokenSheet(document, 'Pipeline')
  await post(owner, sheet.path, { action: sheet.action, id: formValue(sheet.form, 'id') })
  expect((await mcpCall(send, first)).status).toBe(200)
  expect((await mcpCall(send, second)).status).toBe(401)
})

it('selects robots and applies only the submitted lifecycle action and credential id', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  expect(await html(owner, bots)).toContain('No robots yet.')
  const initial = sheets(await html(owner, bots)).find(({ action }) => action === 'create')
  expect(initial?.form).not.toContain('name="role"')
  await post(owner, bots, { action: 'create', name: 'Build robot' })
  const id = await createdBotId('Build robot')
  const selected = `${bots}?bot=${id}`
  const empty = await html(owner, selected)
  expect(empty).toContain(`href="${selected}#bot-tokens" aria-current="true">Build robot`)
  expect(empty).toContain('No credentials for this robot.')
  const human = await db.prepare("SELECT id FROM members WHERE kind = 'human'").first<string>('id')
  for (const nonBot of ['not-an-id', crypto.randomUUID(), human]) {
    expect(await html(owner, `${bots}?bot=${nonBot}`)).not.toContain('id="bot-tokens"')
  }
  expect(await html(owner, `${selected}&after=${id}`)).toContain('id="bot-tokens"')
  const credential = async (name: string) => {
    const result = await post(owner, selected, { action: 'token', id, name, ...(await botTokenContext(id)) })
    const secret = tokenPattern.exec(result)?.[1]
    if (!secret) throw new Error('Expected one-time credential')
    expect(result).toContain('data-secret-flash')
    return secret
  }
  const first = await credential('CI runner')
  const second = await credential('Nightly worker')
  const page = await html(owner, selected)
  expect(page).not.toContain(first)
  expect(page).not.toContain(second)
  const remove = openedSheet(page, 'Deactivate robot', selected)
  expect(remove.action).toBe('remove')
  expect(formValue(remove.form, 'expect')).toBe('active')
  expect(formValue(remove.form, 'id')).toBe(id)
  expect(remove.contents).toContain('Deactivate “Build robot”?')
  expect(remove.contents).toContain('all its credentials will stop working')
  expect((await owner.post(selected, { action: 'role', id, role: 'editor' })).status).toBe(400)
  expect(await whoami(send, first)).toMatchObject({ role: 'member', affiliation: 'internal', kind: 'bot' })
  const credentialRow = (name: string) => {
    const row = Array.from(page.matchAll(/<li>(.*?)<\/li>/gs), ([, contents]) => contents).find((contents) =>
      contents.includes(`<strong>${name}</strong>`),
    )
    if (!row) throw new Error(`Missing credential row for ${name}`)
    return row
  }
  for (const [name, token] of [
    ['CI runner', first],
    ['Nightly worker', second],
  ]) {
    const sheet = openedSheet(credentialRow(name), 'Revoke', selected)
    expect(sheet.action).toBe('revoke')
    expect(sheet.contents).toContain(`Revoke “${name}”?`)
    expect(
      await db
        .prepare('SELECT name FROM api_tokens WHERE id = ? AND token_hash = ?')
        .bind(formValue(sheet.form, 'id'), await hashSecret(token))
        .first('name'),
    ).toBe(name)
  }
  const revoke = openedSheet(credentialRow('CI runner'), 'Revoke', selected)
  expect(
    await post(owner, revoke.path, { action: revoke.action, id: formValue(revoke.form, 'id') }),
  ).toContain('<s>CI runner</s>')
  expect((await mcpCall(send, first)).status).toBe(401)
  expect((await mcpCall(send, second)).status).toBe(200)
  const removed = await post(owner, remove.path, {
    action: remove.action,
    id: formValue(remove.form, 'id'),
    expect: formValue(remove.form, 'expect'),
  })
  expect(removed).toContain('forge-badge--muted">Removed')
  expect(removed).toContain('<s>Nightly worker</s>')
  expect(removed).toContain('Robot deactivated. All its credentials were revoked.')
  const reinstate = directAction(removed, 'reinstate', selected)
  expect(reinstate.form).toContain('>Reactivate robot</button>')
  expect(formValue(reinstate.form, 'id')).toBe(id)
  expect((await mcpCall(send, second)).status).toBe(401)
  const reinstated = await post(owner, reinstate.path, {
    action: reinstate.action,
    id: formValue(reinstate.form, 'id'),
  })
  expect(reinstated).toContain('Previous credentials remain revoked; create new credentials to use it.')
  expect((await mcpCall(send, second)).status).toBe(401)
})

it('rejects malformed or human-targeted robot mutations without changing access, credentials or audit', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin)
  await post(owner, bots, { action: 'create', name: 'Build robot' })
  const id = await createdBotId('Build robot')
  const human = await db.prepare("SELECT id FROM members WHERE kind = 'human'").first<string>('id')
  if (!human) throw new Error('Expected a human member')
  const selected = `${bots}?bot=${id}`
  await post(owner, selected, { action: 'token', id, name: 'CI runner', ...(await botTokenContext(id)) })
  await issueToken(owner, 'Personal fixture')
  const snapshot = async () => {
    const [members, credentials, audit] = await db.batch([
      db.prepare('SELECT id, status, role, removed_at FROM members ORDER BY id'),
      db.prepare('SELECT id, revoked_at FROM api_tokens ORDER BY id'),
      db.prepare('SELECT id, action, detail_json FROM audit_log ORDER BY id'),
    ])
    return [members.results, credentials.results, audit.results]
  }
  const before = await snapshot()
  const malformed = [
    new URLSearchParams([
      ['action', 'remove'],
      ['id', human],
      ['id', id],
      ['expect', 'active'],
    ]),
    new URLSearchParams({ action: 'remove', id, expect: 'active', extra: 'unexpected' }),
    new URLSearchParams({ action: 'remove', expect: 'active' }),
    new URLSearchParams({ action: 'role', id, expect: 'active' }),
    new URLSearchParams({ action: 'token', id, name: 'Missing context' }),
    new URLSearchParams({ action: 'token', id, name: 'Missing generation', role: 'member' }),
    new URLSearchParams({ action: 'token', id, name: 'Missing role', generation: '0' }),
    new URLSearchParams({
      action: 'token',
      id,
      name: 'Invalid generation',
      role: 'member',
      generation: '-1',
    }),
  ]
  for (const body of malformed) {
    expect(
      (await owner.request(selected, { method: 'POST', headers: { origin: manage }, body })).status,
    ).toBe(400)
    expect(await snapshot()).toEqual(before)
  }
  expect(await post(owner, selected, { action: 'remove', id: human, expect: 'active' })).toContain(
    'Bot action not allowed',
  )
  expect(await snapshot()).toEqual(before)
})

it('bounds robot summaries independently of credential history and keeps both cursors', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const one = '00000000-0000-4000-8000-000000000001'
  const many = '00000000-0000-4000-8000-000000000002'
  const now = Date.now()
  const lastUse = now - 3_600_000
  await db.batch([
    db
      .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 51)
      INSERT INTO members (id, kind, name, role, status, created_at)
      SELECT printf('00000000-0000-4000-8000-%012d', n), 'bot',
        printf('Robot %02d', n), 'viewer', 'active', ? FROM numbers`)
      .bind(now),
    db
      .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at, revoked_at, last_used_at)
      VALUES ('a', ?1, 'Used credential', 'fgt_used', 'used', ?2, NULL, ?3 - 60_000),
             ('b', ?1, 'Unused credential', 'fgt_unused', 'unused', ?2, NULL, NULL),
             ('c', ?1, 'Revoked credential', 'fgt_revoked', 'revoked', ?2, ?2, ?3)`)
      .bind(one, now, lastUse),
    db
      .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 2000)
      INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
      SELECT printf('10000000-0000-4000-8000-%012d', n), ?1,
        printf('Credential %d', n), 'fgt_example', printf('hash-%d', n), ?2 FROM numbers`)
      .bind(many, now),
  ])
  const reads: { operation: string; args: unknown[]; rows: number; read: number }[] = []
  const measured = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') {
        return (sql: string) => {
          const statement = target.prepare(sql)
          if (!/json_each|FROM api_tokens WHERE member_id|WHERE id = \? AND kind = 'bot'/.test(sql))
            return statement
          return {
            bind(...args: unknown[]) {
              const bound = statement.bind(...args)
              const read = async (operation: string) => {
                const result = await bound.all()
                reads.push({ operation, args, rows: result.results.length, read: result.meta.rows_read })
                return result.results
              }
              return {
                all: async () => ({ results: await read('all') }),
                first: async () => (await read('first'))[0] ?? null,
              }
            },
          }
        }
      }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const uri = `${bots}?bot=${many}`
  const response = await runtime({ DB: measured })(uri, { headers: { Cookie: owner.cookieHeader() } })
  expect(response.status).toBe(200)
  const page = await response.text()
  expect(bodyRows(page)).toHaveLength(50)
  expect(namedRow(page, 'Robot 01')).toContain('<td>2</td>')
  expect(namedRow(page, 'Robot 01')).toContain(`<time datetime="${new Date(lastUse).toISOString()}" title=`)
  expect(namedRow(page, 'Robot 02')).toContain('<td>100+</td>')
  expect(namedRow(page, 'Robot 02')).toContain('Unknown (sampled history)')
  expect(namedRow(page, 'Robot 03')).toContain('<td>0</td>')
  expect(namedRow(page, 'Robot 03')).toContain('Never used')
  expect(page).toContain(`after=00000000-0000-4000-8000-000000000050&amp;bot=${many}`)
  expect(page).toContain(`tokenAfter=10000000-0000-4000-8000-000000000050#bot-tokens`)
  const next = (label: string) => {
    const href = [...page.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].find(
      ([, , text]) => text === label,
    )?.[1]
    if (!href) throw new Error(`Missing next link: ${label}`)
    return html(owner, href.replaceAll('&amp;', '&'))
  }
  const nextRobots = await next('Next robots')
  expect(bodyRows(nextRobots)).toHaveLength(1)
  expect(namedRow(nextRobots, 'Robot 51')).toContain('Never used')
  expect(nextRobots).toContain('id="bot-tokens"')
  const nextCredentials = await next('Next credentials')
  expect(bodyRows(nextCredentials)).toHaveLength(50)
  expect(nextCredentials).toContain('<strong>Credential 51</strong>')
  expect(nextCredentials).toContain('<strong>Credential 100</strong>')
  expect(nextCredentials).not.toContain('<strong>Credential 50</strong>')
  expect(reads).toHaveLength(3)
  expect(reads.filter(({ operation }) => operation === 'first')).toHaveLength(1)
  expect(reads.find(({ args }) => args.at(-1) === 51)?.rows).toBe(51)
  const summary = reads.find(({ args }) => args[0] === 101)
  expect(summary?.rows).toBe(50)
  expect(summary?.read).toBeLessThan(500)
})

it('pairs redirect creators and removal confirmations with their exact prefixes', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin, { userinfo: { name: 'Alice Example' } })
  expect(await html(owner, redirects)).toContain('No redirects yet.')
  await publish(send, await issueToken(owner, 'Redirect fixture'), 'target', 'Target')
  const prefixes = ['/a/old/files/a-b/', '/a/old/files/a/b/']
  for (const fromPrefix of prefixes) {
    await post(owner, redirects, { action: 'add', fromPrefix, toPrefix: '/a/target/docs/' })
  }
  const page = await html(owner, redirects)
  expect(sheets(page)).toHaveLength(2)
  for (const fromPrefix of prefixes) {
    const row = namedRow(page, `<code>${fromPrefix}</code>`)
    expect(row).toContain('<span aria-hidden="true">→</span><span class="forge-sr-only">to</span>')
    expect(row).toContain('<code>/a/target/docs/</code>')
    expect(row).toContain('Alice Example · <time')
    const sheet = openedSheet(row, 'Remove redirect', redirects)
    expect(sheet.action).toBe('remove')
    expect(sheet.contents).toContain(`Remove redirect from “${fromPrefix}”?`)
    expect(formValue(sheet.form, 'fromPrefix')).toBe(fromPrefix)
    const after = await post(owner, sheet.path, {
      action: sheet.action,
      fromPrefix: formValue(sheet.form, 'fromPrefix'),
      targetId: formValue(sheet.form, 'targetId'),
      targetPath: formValue(sheet.form, 'targetPath'),
    })
    expect(after).not.toContain(`<code>${fromPrefix}</code>`)
    if (fromPrefix === prefixes[0]) expect(after).toContain(`<code>${prefixes[1]}</code>`)
  }
})

it('shows the restore boundary without offering restore once a purge starts', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin)
  const now = Date.now()
  const ownerId = await db.prepare('SELECT id FROM members').first<string>('id')
  for (const [slug, title, age] of [
    ['one-day', 'One day', deletedRetentionMs - 86_400_000],
    ['almost-day', 'Almost a day', deletedRetentionMs - (23 * 60 + 59) * 60_000],
    ['last-hour', '  ', deletedRetentionMs - 3_600_000],
    ['less-than-hour', 'Nearly expired', deletedRetentionMs - 59 * 60_000],
    ['expired-item', 'Expired item', deletedRetentionMs],
    ['purging-item', 'Purging item', 0],
  ] as const) {
    await db
      .prepare(`INSERT INTO artefacts
      (id, slug, title, visibility, current_revision, created_by, created_at, updated_at, deleted_at)
      VALUES (?1, ?1, ?2, 'private', 1, ?3, ?4, ?4, ?5)`)
      .bind(slug, title, ownerId, now, now - age)
      .run()
  }
  await db
    .prepare("INSERT INTO artefact_purges (slug, artefact_id) VALUES ('purging-item', 'purging-item')")
    .run()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  try {
    const page = await html(owner, deleted)
    const lastHour = namedRow(page, '<code class="forge-admin-meta">last-hour</code>')
    expect(lastHour).toContain('<td title="last-hour"><code')
    expect(lastHour).toContain(
      `title="${absoluteTime({ locale: 'en', timeZone: 'UTC' }, now + 3_600_000)}">For 1 more hour`,
    )
    expect(namedRow(page, 'One day')).toContain('For 1 more day')
    expect(namedRow(page, 'Almost a day')).toContain('For 23 more hours')
    expect(lastHour).toContain('Restore document')
    expect(namedRow(page, 'Nearly expired')).toContain('For less than an hour')
    expect(namedRow(page, 'Expired item')).toContain('forge-badge--muted">Restore period expired')
    expect(namedRow(page, 'Expired item')).not.toContain('Restore document')
    const purging = namedRow(page, 'Purging item')
    expect(purging).toContain('forge-badge--warn">Purge started')
    expect(purging).toContain('Resume purge')
    expect(purging).not.toContain('For 30 more days')
    expect(purging).not.toContain('Restore document')
  } finally {
    vi.useRealTimers()
  }
})
it('revokes an internal member’s personal token when their affiliation becomes external', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const publisher = await idp.signedIn(send, 'publisher')
  const member = await listedId(owner, members, 'publisher@example.test')
  await issueToken(publisher, 'Downgrade fixture')
  const id = await db
    .prepare('SELECT id FROM api_tokens WHERE member_id = ?')
    .bind(member)
    .first<string>('id')
  if (!id) throw new Error('Expected publisher token')
  await post(owner, members, { action: 'affiliation', id: member, affiliation: 'external' })
  expect(await revokeOwnToken(db, member, id, Date.now())).toBe(false)
  expect(await db.prepare('SELECT revoked_at FROM api_tokens WHERE id = ?').bind(id).first()).toEqual({
    revoked_at: expect.any(Number),
  })
})

it('finds substrings in titles and slugs with the same Unicode matching as the public gallery', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Search publisher')
  await publish(send, token, 'weekly-scorecard', 'Weekly summary')
  await publish(send, token, 'review', 'Annual audit summary')
  await publish(send, token, 'season', 'Rapport d’été')
  await publish(send, token, 'tram', 'İstanbul')
  const find = (q: string) => html(owner, `/artefacts?${new URLSearchParams({ q, view: 'list' })}`)
  expect(await find('score')).toContain('href="/view/weekly-scorecard"')
  expect(await find('AUDIT')).toContain('href="/view/review"')
  expect(await find('  E\u0301TE\u0301  ')).toContain('href="/view/season"')
  expect(await find('i')).not.toContain('href="/view/tram"')
  expect(await find('i\u0307stanbul')).toContain('href="/view/tram"')
})

it('decodes malformed UTF-8 in search queries the same way on both hosts', async () => {
  const send = runtime({ PUBLIC_INDEX: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Search publisher')
  await publish(send, token, 'decoded', 'Decoded �')
  await publish(send, token, 'literal', 'Literal %FF')
  for (const slug of ['decoded', 'literal']) {
    const path = `/artefacts/${slug}`
    await post(owner, path, {
      action: 'access',
      visibility: 'public',
      internalAccess: 'editor',
      artefactId: await artefactId(owner, documentPage(slug)),
    })
  }
  const managePage = await html(owner, '/artefacts?q=%FF&view=list')
  expect(managePage).toContain('href="/view/decoded"')
  expect(managePage).not.toContain('href="/view/literal"')
  const publicPage = await (await send(`${read}/?q=%FF`)).text()
  expect(publicPage).toContain(`href="${read}/a/decoded/"`)
  expect(publicPage).not.toContain(`href="${read}/a/literal/"`)
})

it.each(['Manage catalogue', 'public gallery'])(
  'ignores emoji variation selectors in the %s',
  async (surface) => {
    const send = runtime({ PUBLIC_INDEX: 'true' })
    const owner = await mockProvider().signedIn(send, admin)
    const token = await issueToken(owner, 'Search publisher')
    for (const [slug, title] of [
      ['plain', '✈'],
      ['text', '✈\uFE0E'],
      ['emoji', '✈\uFE0F'],
    ]) {
      await publish(send, token, slug, `Trip ${title}`)
      const path = `/artefacts/${slug}`
      await post(owner, path, {
        action: 'access',
        visibility: 'public',
        internalAccess: 'editor',
        artefactId: await artefactId(owner, documentPage(slug)),
      })
    }
    const inManage = surface === 'Manage catalogue'
    for (const q of ['✈', '✈\uFE0E', '✈\uFE0F', '\uFE0F', '\uFE0F ✈ \uFE0E']) {
      const params = new URLSearchParams({ q, view: 'list' })
      const body = inManage
        ? await html(owner, `/artefacts?${params}`)
        : await (await send(`${read}/?${params}`)).text()
      for (const slug of ['plain', 'text', 'emoji']) {
        expect(body, `query ${JSON.stringify(q)}, result ${slug}`).toContain(
          inManage ? `href="/view/${slug}"` : `href="${read}/a/${slug}/"`,
        )
      }
    }
  },
)

it.each([
  ['Manage catalogue', '\uFE0F ✈ \uFE0E', '✈'],
  ['public gallery', '\uFE0F ✈ \uFE0E', '✈'],
  ['Manage catalogue', '\uFE0F \uFE0E', ''],
  ['public gallery', '\uFE0F \uFE0E', ''],
  ['Manage catalogue', `${'\uFE0F'.repeat(100)} ✈`, '✈'],
  ['public gallery', `${'\uFE0F'.repeat(100)} ✈`, '✈'],
])('cleans %s query %j to %j before searching', async (surface, query, cleaned) => {
  const send = runtime({ PUBLIC_INDEX: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Search publisher')
  for (const [slug, title] of [
    ['flight', '✈'],
    ['map', 'Map'],
  ]) {
    const path = `/artefacts/${slug}`
    await publish(send, token, slug, title)
    await post(owner, path, {
      action: 'access',
      visibility: 'public',
      internalAccess: 'editor',
      artefactId: await artefactId(owner, documentPage(slug)),
    })
  }
  await db.prepare("UPDATE artefacts SET updated_at = updated_at + 1000 WHERE slug = 'map'").run()
  const inManage = surface === 'Manage catalogue'
  const params = new URLSearchParams({ q: query, view: 'list' })
  const body = inManage
    ? await html(owner, `/artefacts?${params}`)
    : await (await send(`${read}/?${params}`)).text()
  const flight = inManage ? 'href="/view/flight"' : `href="${read}/a/flight/"`
  const map = inManage ? 'href="/view/map"' : `href="${read}/a/map/"`
  expect(body).toContain(flight)
  if (cleaned) {
    expect(body).not.toContain(map)
  } else {
    expect(body).toContain(map)
    if (inManage) expect(body.indexOf(map)).toBeLessThan(body.indexOf(flight))
  }
  expect(body).toContain(`value="${cleaned}" maxlength="${inManage ? 200 : 100}"`)
})

it('accepts and uses the distinguishing suffix of a long Manage tray search', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Long search publisher')
  const prefix = 'Repeated '.repeat(12)
  await publish(send, token, 'accented-report', `${prefix}Café`)
  await publish(send, token, 'unaccented-report', `${prefix}Cafe`)

  const connect = await html(owner, '/connect')
  expect(connect).toMatch(
    /<form class="forge-search" action="\/artefacts" method="get">.*?name="q" maxlength="200"/s,
  )

  const results = await html(
    owner,
    `/artefacts?${new URLSearchParams({ q: `${prefix}CAFE\u0301`, view: 'list' })}`,
  )
  expect(results).toContain('href="/view/accented-report"')
  expect(results).not.toContain('href="/view/unaccented-report"')
})

it.each(['recent', 'title'])(
  'continues %s pagination when a readable artefact moves before the cursor',
  async (sort) => {
    const send = runtime()
    const idp = mockProvider()
    const owner = await idp.signedIn(send, admin)
    const reader = await idp.signedIn(send, 'catalogue-reader')
    const token = await issueToken(owner, 'Search publisher')
    await publish(send, token, 'item-051-score', 'Weekly score z')
    await db
      .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 50)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('item-%03d-score', n), 'Weekly score', visibility,
    current_revision, created_by, created_at, updated_at - 1
    FROM artefacts, numbers WHERE slug = 'item-051-score'`)
      .run()
    await db.prepare("UPDATE artefacts SET updated_at = updated_at - 2 WHERE slug = 'item-051-score'").run()
    await publish(send, token, 'hidden-score', 'A private score')
    await post(owner, '/artefacts/hidden-score', {
      action: 'access',
      visibility: 'private',
      internalAccess: 'none',
      artefactId: await artefactId(owner, documentPage('hidden-score')),
    })
    const first = await html(reader, `/artefacts?q=score&sort=${sort}&view=list`)
    expect(first.match(/href="\/view\/item-\d+-score"/g)).toHaveLength(50)
    expect(first).not.toContain('href="/view/item-051-score"')
    const next = /href="([^"]+)"[^>]*>Next page<\/a>/.exec(first)?.[1]?.replaceAll('&amp;', '&')
    if (!next) throw new Error('Expected catalogue continuation')

    await publish(send, token, 'hidden-score', 'A private score', 1, '<h1>Hidden update</h1>')
    const unchanged = await html(reader, next)
    expect(unchanged).not.toContain('Your role or group memberships changed while you were browsing.')
    expect(unchanged).not.toContain('href="/view/hidden-score"')
    expect(unchanged).toContain('>All access (51)</option>')
    expect(unchanged.match(/href="\/view\/item-\d+-score"/g)).toEqual(['href="/view/item-051-score"'])
    expect(unchanged).not.toContain('Next page')
    expect(unchanged).not.toContain('Return to the first page')
    expect(unchanged.match(/<option value="[^"]*"[^>]*>[^<]+ \(\d+\)<\/option>/g)).toEqual(
      first.match(/<option value="[^"]*"[^>]*>[^<]+ \(\d+\)<\/option>/g),
    )

    await publish(send, token, 'item-051-score', 'A weekly score z', 1, '<h1>Readable update</h1>')
    const continued = await html(reader, next)
    expect(continued).not.toContain('Your role or group memberships changed while you were browsing.')
    expect(continued).not.toContain('Return to the first page')
    expect(continued).not.toContain('href="/view/item-051-score"')
    expect(await html(reader, `/artefacts?sort=${sort}&q=score&view=list`)).toContain(
      'href="/view/item-051-score"',
    )
  },
)

it.each(['recent', 'title'] as const)(
  'restarts %s search when a group membership makes a previously hidden prefix result readable',
  async (sort) => {
    await groupSearchContinuation(sort, 'matching')
  },
)

it.each(['no grant', 'outside search', 'other reader', 'role'] as const)(
  'checks reader authority when a group change is %s',
  async (scenario) => {
    await groupSearchContinuation('title', scenario)
  },
)

async function groupSearchContinuation(
  sort: 'recent' | 'title',
  scenario: 'matching' | 'no grant' | 'outside search' | 'other reader' | 'role',
) {
  const fixture = await groupFixture()
  const { send, owner } = fixture
  const reader = await addMember(fixture, 'catalogue-reader', 'internal')
  const baseline = await createGroup(owner, 'catalogue-baseline', 'Catalogue baseline', 'internal')
  const added = await createGroup(owner, 'catalogue-added', 'Catalogue added', 'internal')
  await groupChange(owner, baseline, 'add-member', { memberId: reader.id })
  const token = await issueToken(owner, 'Group search publisher')
  await publish(send, token, 'seed', 'Seed')
  const grant = async (slug: string, group: { path: string; groupId: string }) => {
    const path = `/artefacts/${slug}`
    const document = await html(owner, documentPage(slug))
    await post(owner, path, {
      action: 'access',
      artefactId: formValue(document, 'artefactId'),
      visibility: 'private',
      internalAccess: 'none',
      groups: '',
      groupChoice: `${group.path.split('/').at(-1)} ${group.groupId}`,
      groupAccess: 'reader',
      grantSnapshot: formValue(document, 'grantSnapshot'),
    })
  }
  await grant('seed', baseline)
  await db.batch([
    db.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 51)
      INSERT INTO artefacts (id, slug, title, visibility, internal_access, current_revision, created_by, created_at, updated_at)
      SELECT printf('10000000-0000-4000-8000-%012d', n), printf('item-%03d-score', n), 'Weekly score',
      visibility, internal_access, current_revision, created_by, created_at, updated_at - 100
      FROM artefacts, numbers WHERE slug = 'seed'`),
    db.prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      SELECT a.id, g.group_id, g.access, g.granted_by, g.granted_at
      FROM artefacts a, artefact_grants g JOIN artefacts seed ON seed.id = g.artefact_id
      WHERE a.slug LIKE 'item-%-score' AND seed.slug = 'seed'`),
    db.prepare(`INSERT INTO artefact_tags (artefact_id, tag)
      SELECT id, 'finance' FROM artefacts WHERE slug LIKE 'item-%-score'`),
  ])
  const candidate = scenario === 'outside search' ? 'zz-051-other' : 'zz-051-score'
  await publish(send, token, candidate, scenario === 'outside search' ? 'A different item' : 'A score')
  await grant(candidate, scenario === 'no grant' ? baseline : added)
  // The ungranted scenario must remain unreadable even though the reader has the baseline group.
  if (scenario === 'no grant') {
    const unrelated = await createGroup(owner, 'catalogue-unrelated', 'Catalogue unrelated', 'internal')
    await grant(candidate, unrelated)
  }
  await db
    .prepare(
      "INSERT INTO artefact_tags (artefact_id, tag) SELECT id, 'finance' FROM artefacts WHERE slug = ?",
    )
    .bind(candidate)
    .run()
  const settings = { q: 'score', sort, visibility: 'team', tag: 'finance', view: 'list' }
  const first = await html(reader.browser, `/artefacts?${new URLSearchParams(settings)}`)
  expect(first.match(/href="\/view\/item-\d+-score"/g)).toHaveLength(50)
  expect(first).not.toContain(`href="/view/${candidate}"`)
  expect((await reader.browser.request(documentPage(candidate))).status).toBe(404)
  const next = /href="([^"]+)"[^>]*>Next page<\/a>/.exec(first)?.[1]?.replaceAll('&amp;', '&')
  if (!next) throw new Error('Expected catalogue continuation')

  let currentReader = reader.browser
  let changedMember = reader
  if (scenario === 'role') {
    await db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(reader.id).run()
    currentReader = await fixture.idp.signedIn(send, 'catalogue-reader', identity('catalogue-reader'))
  } else {
    if (scenario === 'other reader') {
      changedMember = await addMember(fixture, 'other-catalogue-reader', 'internal')
    }
    await groupChange(owner, added, 'add-member', { memberId: changedMember.id })
  }
  const continued = await html(currentReader, next)
  if (scenario === 'other reader') {
    expect(continued).not.toContain('Your role or group memberships changed while you were browsing.')
    expect(continued).not.toContain('Return to the first page')
    expect(continued).toContain('href="/view/item-051-score"')
    expect(continued).not.toContain(`href="/view/${candidate}"`)
    expect((await reader.browser.request(documentPage(candidate))).status).toBe(404)
    expect((await changedMember.browser.request(documentPage(candidate))).status).toBe(200)
    return
  }
  expect(continued).toContain('Your role or group memberships changed while you were browsing.')
  expect(continued).not.toContain('data-catalogue-feed=')
  expect(continued).not.toContain('Next page')
  const restart = /href="([^"]+)">Return to the first page<\/a>/
    .exec(continued)?.[1]
    ?.replaceAll('&amp;', '&')
  if (!restart) throw new Error('Expected the restart link')
  const restartUrl = new URL(restart, manage)
  expect(restartUrl.pathname).toBe('/artefacts')
  expect(restartUrl.searchParams.has('cursor')).toBe(false)
  for (const [key, value] of Object.entries(settings)) expect(restartUrl.searchParams.get(key)).toBe(value)
  const restarted = await html(currentReader, restartUrl)
  if (scenario === 'matching' || scenario === 'role') {
    expect(restarted).toContain(`href="/view/${candidate}"`)
  } else {
    expect(restarted).not.toContain(`href="/view/${candidate}"`)
  }
  expect((await currentReader.request(documentPage(candidate))).status).toBe(
    scenario === 'no grant' ? 404 : 200,
  )
}

it('serves paginated catalogue hooks and allows only the emitted scripts in Manage CSP', async () => {
  const send = runtime({ PUBLIC_INDEX: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Catalogue fixture'), 'item-052', 'Weekly score')
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 51)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('item-%03d', n), title, visibility,
    current_revision, created_by, created_at, updated_at + n
    FROM artefacts, numbers WHERE slug = 'item-052'`)
    .run()
  const start = Date.now()
  const renamedId = '10000000-0000-4000-8000-000000000002'
  const setSlug = (slug: string) =>
    db.prepare('UPDATE artefacts SET slug = ? WHERE id = ?').bind(slug, renamedId).run()
  async function catalogueHtml(response: Response) {
    expect(response.status).toBe(200)
    const scripts: string[] = []
    const reader = new HTMLRewriter().on('script', {
      element() {
        scripts.push('')
      },
      text(chunk) {
        scripts[scripts.length - 1] += chunk.text
      },
    })
    const body = await reader.transform(response).text()
    const hashes = scripts.map((script) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`)
    expect(hashes).toHaveLength(3)
    const policy = response.headers.get('Content-Security-Policy')?.split('; ')
    const scriptPolicy = policy?.find((rule) => rule.startsWith('script-src '))
    expect(scriptPolicy?.slice(11).split(' ').sort()).toEqual(hashes.sort())
    expect(policy?.filter((rule) => rule.startsWith('connect-src '))).toEqual(["connect-src 'self'"])
    return body
  }
  let nextPath: string | undefined
  for (const q of ['', 'score']) {
    for (const view of ['grid', 'list']) {
      const path = `/artefacts?${new URLSearchParams({ q, view })}`
      const body = await catalogueHtml(await owner.request(path))
      expect(body).toContain(`data-catalogue-feed="${view}"`)
      expect(body).toContain('data-catalogue-results=""')
      const tag = view === 'grid' ? 'li' : 'tr'
      const itemIds = (markup: string) =>
        Array.from(
          markup.matchAll(new RegExp(`<${tag}[^>]* data-artefact-id="([^"]+)"`, 'g')),
          (match) => match[1],
        )
      const firstIds = itemIds(body)
      expect(new Set(firstIds).size).toBe(50)
      expect(firstIds).toContain(renamedId)
      const href = /<a class="forge-page-link" href="([^"]+)"/.exec(body)?.[1]
      if (!href) throw new Error('Expected a server-rendered continuation')
      nextPath = href.replaceAll('&amp;', '&')
      if (q) await setSlug('item-053')
      const last = await catalogueHtml(await owner.request(nextPath, { headers: navigation }))
      expect(last).toContain('href="/view/item-052"')
      const laterIds = itemIds(last)
      expect(laterIds).not.toContain(renamedId)
      if (q) await setSlug('item-002')
      expect(laterIds).toHaveLength(2)
      expect(last).not.toContain('class="forge-page-link"')
    }
  }
  expect((await html(owner, '/connect')).match(/<script>/g)).toHaveLength(2)
  const readPolicy = (await send(read)).headers.get('Content-Security-Policy')
  expect(readPolicy).not.toContain('connect-src')
  expect(readPolicy).not.toContain('script-src')
  if (!nextPath) throw new Error('Expected a catalogue continuation')
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(start + 11 * 60_000)
    const refused = await owner.request(nextPath, { headers: { 'Sec-Fetch-Mode': 'same-origin' } })
    expect(refused.status).toBe(401)
    expect(refused.headers.get('Content-Type')).not.toMatch(/^text\/html/i)
    const retry = await owner.request(nextPath, { headers: navigation })
    expect(retry.status).toBe(302)
    expect(location(retry).searchParams.get('prompt')).toBe('none')
  } finally {
    vi.useRealTimers()
  }
})

it('searches only within the selected access state', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Search publisher')
  await publish(send, token, 'internal', 'Weekly score summary')
  await publish(send, token, 'shared-score', 'Weekly figures')
  await publish(send, token, 'open-score', 'Public score summary')
  await post(owner, '/artefacts/shared-score', {
    action: 'create-share',
    label: 'Readers',
    artefactId: await artefactId(owner, documentPage('shared-score')),
  })
  await post(owner, '/artefacts/open-score', {
    action: 'access',
    visibility: 'public',
    internalAccess: 'editor',
    artefactId: await artefactId(owner, documentPage('open-score')),
  })
  const viewer = await mockProvider().signedIn(send, 'catalogue-search-reader')
  for (const [visibility, slugs] of [
    ['internal', ['internal', 'shared-score']],
    ['shared', ['shared-score']],
    ['public', ['open-score']],
  ] as const) {
    const page = await html(viewer, `/artefacts?q=score&visibility=${visibility}&view=list`)
    expect([...page.matchAll(/href="\/view\/([^"?]+)"/g)].map((match) => match[1]).sort()).toEqual(slugs)
  }
})

it('filters shared artefacts independently of their audience and counts only readable artefacts', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Shared state publisher')
  await publish(send, token, 'notes', 'Private deck')
  await post(owner, '/artefacts/notes', {
    action: 'access',
    visibility: 'private',
    internalAccess: 'none',
    artefactId: await artefactId(owner, documentPage('notes')),
  })
  await publish(send, token, 'deck', 'Shared deck')
  await publish(send, token, 'open', 'Open deck')
  await publish(send, token, 'archived', 'Archived deck')
  await post(owner, '/artefacts/archived', {
    action: 'delete',
    artefactId: await artefactId(owner, documentPage('archived')),
  })
  const deck = { artefactId: await artefactId(owner, documentPage('deck')) }
  const open = { artefactId: await artefactId(owner, documentPage('open')) }
  await post(owner, '/artefacts/deck', { action: 'create-share', label: 'Readers', ...deck })
  await post(owner, '/artefacts/open', { action: 'create-share', label: 'Readers', ...open })
  await post(owner, '/artefacts/open', {
    action: 'access',
    visibility: 'public',
    internalAccess: 'none',
    ...open,
  })
  const idp = mockProvider()
  const viewer = await idp.signedIn(send, 'catalogue-reader')
  const list = await html(viewer, '/artefacts?view=list')
  const grid = await html(viewer, '/artefacts?view=grid')
  for (const state of ['Internal', 'Share link', 'Public']) {
    expect(grid).toContain(`>${state}</span>`)
    expect(list).toContain(`>${state}</span>`)
  }
  expect(grid).not.toContain('Private deck')
  const filtered = await html(viewer, '/artefacts?q=open&visibility=shared&view=list')
  const filters = Array.from(
    filtered.matchAll(/<option value="([^"]*)"([^>]*)>([^<]+) \((\d+)\)<\/option>/g),
    ([, value, attributes, label, count]) => [value, attributes.includes('selected'), label, Number(count)],
  )
  expect(filters).toEqual([
    ['', false, 'All access', 2],
    ['private', false, 'Private', 0],
    ['team', false, 'Team', 0],
    ['internal', false, 'Internal', 1],
    ['client', false, 'Client', 0],
    ['shared', true, 'Share link', 2],
    ['public', false, 'Public', 1],
  ])
  expect(formValue(filtered, 'q')).toBe('open')
  expect(formValue(filtered, 'view')).toBe('list')
  expect(filtered).toContain('data-catalogue-count="">1</span>')
  expect(grid).not.toContain('Archived deck')
  // An address saved before an upgrade keeps its other filters.
  const retired = await html(viewer, '/artefacts?visibility=groups&sort=title&cursor=old')
  expect(retired).toMatch(/<option value="" selected/)
  expect(retired).toMatch(/<option value="title" selected/)
  const guest = new Browser(send)
  const login = await guest.request('/artefacts')
  expect(location(login).pathname).toBe('/login')
  expect(await login.text()).not.toContain('name="visibility"')
  const pending = await idp.signedIn(
    runtime({ AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: false }]) }),
    'pending-reader',
  )
  const approval = await pending.request('/artefacts')
  expect(approval.status).toBe(303)
  expect(approval.headers.get('Location')).toBe('/')
  const approvalPage = await html(pending, '/')
  expect(approvalPage).toContain('Pending access')
  expect(approvalPage).not.toContain('name="visibility"')
  expect(approvalPage).not.toContain('class="forge-nav"')
  expect(approvalPage).not.toContain('data-forge-search')
  const titles = async (filter: string) => {
    const page = await html(owner, `/artefacts?${filter}`)
    return ['Private deck', 'Shared deck', 'Open deck'].filter((title) => page.includes(title))
  }
  expect(await titles('visibility=shared')).toEqual(['Shared deck', 'Open deck'])
  expect(await titles('visibility=private')).toEqual(['Private deck'])
  expect(await titles('visibility=internal')).toEqual(['Shared deck'])
  expect(await titles('visibility=public')).toEqual(['Open deck'])
  expect(await titles('q=shared&visibility=shared')).toEqual(['Shared deck'])
  expect(await titles('q=shared&visibility=private')).toEqual([])
  await post(owner, '/artefacts/open', { action: 'revoke-all', confirmedCount: '1', ...open })

  const shareId = await db
    .prepare('SELECT s.id FROM share_links s JOIN artefacts a ON a.id = s.artefact_id WHERE a.slug = ?')
    .bind('deck')
    .first<string>('id')
  if (!shareId) throw new Error('Expected a share link')
  await post(owner, '/artefacts/deck', { action: 'revoke-share', id: shareId, ...deck })
  expect(await titles('visibility=shared')).toEqual([])
  expect(await titles('visibility=internal')).toEqual(['Shared deck'])
  expect(await html(viewer, '/artefacts')).toContain('>Share link (0)</option>')

  // An older shared artefact still appears on the first page when newer artefacts are not shared.
  await post(owner, '/artefacts/deck', { action: 'create-share', label: 'Readers again', ...deck })
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 60)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('20000000-0000-4000-8000-%012d', n), printf('filler-%02d', n), 'Filler', 'private',
    current_revision, created_by, created_at, updated_at + n FROM artefacts, numbers WHERE slug = 'deck'`)
    .run()
  const first = await html(owner, '/artefacts?visibility=shared')
  expect(first).toContain('Shared deck')
  expect(first).not.toContain('Private deck')
  expect(first).not.toContain('Next page')
})

it('paginates substring matches in update order across both visibility scopes', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Catalogue search fixture'), 'seed', 'Seed')
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 130)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n),
    printf(CASE WHEN n % 2 = 0 THEN 'weekly-%03d-score' ELSE 'weekly-%03d-note' END, n),
    CASE WHEN n % 2 = 0 THEN 'Weekly score' ELSE 'Weekly note' END,
    CASE WHEN n % 4 < 2 THEN 'public' ELSE 'private' END,
    current_revision, created_by, created_at, updated_at + n / 4 FROM artefacts, numbers WHERE slug = 'seed'`)
    .run()
  const path = '/artefacts?q=score&view=list'
  const first = await html(owner, path)
  let page = first
  const seen: string[] = []
  let pages = 0
  while (true) {
    const matches = Array.from(page.matchAll(/href="\/view\/(weekly-[^"?]+)"/g), ([, slug]) => slug)
    expect(matches).toHaveLength(pages === 0 ? 50 : 15)
    seen.push(...matches)
    pages++
    const next = /href="([^"]+)"[^>]*>Next page<\/a>/.exec(page)?.[1]?.replaceAll('&amp;', '&')
    if (!next) break
    expect(pages).toBeLessThan(3)
    const url = new URL(next, manage)
    expect(url.searchParams.get('view')).toBe('list')
    if (pages === 1) {
      for (const [key, value] of [
        ['q', 'note'],
        ['visibility', 'public'],
        ['sort', 'title'],
      ]) {
        const modified = new URL(url)
        modified.searchParams.set(key, value)
        await html(owner, modified, 400)
      }
    }
    page = await html(owner, url)
  }
  expect(pages).toBe(2)
  expect(seen).toEqual(
    Array.from({ length: 65 }, (_, i) => `weekly-${String(130 - 2 * i).padStart(3, '0')}-score`),
  )
  for (const oldCursor of [
    ['score', null, 'slug', '73636F7265!old', ''],
    ['score', null, 'title', '73636F7265!old', ''],
    ['score', null, 'recent', 1, 'old'],
  ]) {
    const stale = new URL(path, manage)
    stale.searchParams.set('cursor', base64url.encode(JSON.stringify(oldCursor)))
    const invalid = await html(owner, stale, 400)
    expect(invalid).not.toContain('data-catalogue-feed')
  }
})

it('composes exact tags, text search, access, presentation and catalogue pagination', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Tag catalogue fixture'), 'seed', 'Seed')
  await db.batch([
    db.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 54)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('weekly-%03d', n), 'Weekly update',
    CASE WHEN n = 53 THEN 'public' ELSE 'private' END,
    current_revision, created_by, created_at, updated_at + n FROM artefacts, numbers WHERE slug = 'seed'`),
    db.prepare(`INSERT INTO artefact_tags (artefact_id, tag)
    SELECT id, CASE WHEN slug = 'weekly-052' THEN 'finance-team' ELSE 'finance' END
    FROM artefacts WHERE slug LIKE 'weekly-%'
    UNION ALL
    SELECT id, 'quarterly-brief' FROM artefacts WHERE slug LIKE 'weekly-%' AND slug <> 'weekly-054'`),
  ])
  const visibleSlugs = (markup: string) =>
    Array.from(markup.matchAll(/href="\/view\/(weekly-\d+)"/g), ([, slug]) => slug)
  const path = '/artefacts?q=brief&visibility=internal&tag=finance&sort=title&view=list'
  const first = await html(owner, path)
  expect(visibleSlugs(first)).toHaveLength(50)
  expect(formValue(first, 'tag')).toBe('finance')
  expect(first).toMatch(/class="forge-catalogue-about">[^<]*quarterly-brief/)
  expect(first).toContain('<option value="title" selected="">Title</option>')
  expect(first).toContain(
    'name="return" value="/artefacts?sort=title&amp;q=brief&amp;visibility=internal&amp;tag=finance"',
  )
  const next = /href="([^"]+)"[^>]*>Next page<\/a>/.exec(first)?.[1]?.replaceAll('&amp;', '&')
  if (!next) throw new Error('Expected a filtered continuation')
  const url = new URL(next, manage)
  for (const [key, value] of Object.entries({
    q: 'brief',
    visibility: 'internal',
    tag: 'finance',
    sort: 'title',
    view: 'list',
  }))
    expect(url.searchParams.get(key)).toBe(value)
  const second = await html(owner, url)
  expect(visibleSlugs(second)).toHaveLength(1)
  expect(second).not.toContain('Next page')
  expect([...visibleSlugs(first), ...visibleSlugs(second)].sort()).toEqual(
    Array.from({ length: 51 }, (_, i) => `weekly-${String(i + 1).padStart(3, '0')}`),
  )
  url.searchParams.set('tag', 'finance-team')
  await html(owner, url, 400)
  const grid = await html(owner, '/artefacts?tag=finance-team&view=grid')
  expect(visibleSlugs(grid)).toEqual(['weekly-052'])
  expect(grid).toMatch(/class="forge-catalogue-about">[^<]*finance-team/)
})

it('clears only search and filters, without using the true empty-catalogue state', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const firstUse = await html(owner, '/artefacts')
  expect(firstUse).toContain('No documents in your catalogue yet.')
  expect(firstUse).toContain('<a href="/connect">Connect an agent</a>')
  const filtered = await html(owner, '/artefacts?q=unknown')
  expect(filtered).toContain('No results.')
  expect(filtered).toContain('<a href="/artefacts">Clear filters</a>')
  expect(filtered).not.toContain('<a href="/connect">Connect an agent</a>')
  await publish(send, await issueToken(owner, 'Empty state fixture'), 'sample', 'Sample report')
  for (const filter of ['q=unknown', 'visibility=public', 'tag=missing']) {
    const empty = await html(owner, `/artefacts?${filter}&sort=title&view=list`)
    expect(empty).not.toContain('No documents in your catalogue yet.')
    expect(empty).toContain('No results.')
    expect(empty).not.toContain('<a href="/connect">Connect an agent</a>')
    const target = /href="([^"]+)">Clear filters<\/a>/.exec(empty)?.[1]?.replaceAll('&amp;', '&')
    expect(target).toBe('/artefacts?sort=title&view=list')
    if (!target) throw new Error('Expected the clear-filters link')
    const cleared = await html(owner, target)
    expect(cleared).toContain('href="/view/sample"')
    expect(cleared).not.toContain('Clear filters')
  }
})

it('remembers the catalogue view only after a same-origin form submission', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const endpoint = '/_forge/catalogue-view'
  const filters = '/artefacts?q=sample&visibility=public&tag=finance&sort=title'
  const initial = await html(owner, `${filters}&view=list`)
  expect(initial).toContain('data-catalogue-feed="list"')
  const form = /<form[^>]*action="\/_forge\/catalogue-view"[^>]*>(.*?)<\/form>/s.exec(initial)?.[1]
  if (!form) throw new Error('Expected the view form')
  const values = { view: 'grid', return: formValue(form, 'return').replaceAll('&amp;', '&') }
  const denied = await owner.post(endpoint, values, read)
  expect(denied.status).toBe(403)
  expect(denied.headers.has('Set-Cookie')).toBe(false)
  expect((await owner.post(endpoint, { ...values, return: '//unrelated.example/' })).status).toBe(400)
  expect((await owner.post(endpoint, { ...values, view: 'unknown' })).status).toBe(400)
  const accepted = await owner.post(endpoint, values)
  expect(accepted.status).toBe(303)
  expect(accepted.headers.get('Set-Cookie')).toBe(
    '__Host-forge-catalogue-view=grid; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax',
  )
  expect(Object.fromEntries(location(accepted).searchParams)).toEqual(
    Object.fromEntries(new URL(filters, manage).searchParams),
  )
  expect(await html(owner, location(accepted))).toContain('data-catalogue-feed="grid"')
  expect(await html(owner, '/artefacts?view=list')).toContain('data-catalogue-feed="list"')
  expect(await html(owner, '/artefacts')).toContain('data-catalogue-feed="grid"')
  expect((await owner.post(endpoint, { ...values, view: 'list' })).status).toBe(303)
  expect(await html(owner, '/artefacts')).toContain('data-catalogue-feed="list"')
  expect((await send(new URL(endpoint, read), { headers: { Cookie: owner.cookieHeader() } })).status).toBe(
    404,
  )
})

it('lets artefact editors replace and clear tags without a new revision and rejects stale forms', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const publisher = await idp.signedIn(send, 'publisher')
  const viewer = await idp.signedIn(send, 'viewer')
  const publisherId = await listedId(owner, members, 'publisher@example.test')
  const viewerId = await listedId(owner, members, 'viewer@example.test')
  await post(owner, members, { action: 'affiliation', id: viewerId, affiliation: 'external' })
  const token = await issueToken(owner, 'Tag editor fixture')
  await publish(send, token, slug, 'Quarterly report')
  await post(owner, detail, {
    action: 'access',
    visibility: 'public',
    internalAccess: 'editor',
    artefactId: await artefactId(owner),
  })
  const initial = directAction(await html(publisher, room), 'tags', `${detail}?panel=details`)
  const identity = { artefactId: formValue(initial.form, 'artefactId') }
  expect(formValue(initial.form, 'tags')).toBe('')

  const saved = await post(publisher, initial.path, {
    action: initial.action,
    tags: 'review, finance',
    ...identity,
  })
  expect(formValue(directAction(saved, 'tags', `${detail}?panel=details`).form, 'tags')).toBe(
    'finance, review',
  )
  const frenchHeaders = { 'Accept-Language': 'fr' }
  const catalogue = await publisher.request('/artefacts?tag=finance', { headers: frenchHeaders })
  const catalogueHtml = await catalogue.text()
  expect(catalogue.headers.get('Content-Language')).toBe('fr')
  expect(catalogueHtml).toContain('Filtrer par tag')
  expect(catalogueHtml).toMatch(/class="forge-catalogue-about">[^<]*finance/)
  const editor = await publisher.request(room, { headers: frenchHeaders })
  expect(editor.headers.get('Content-Language')).toBe('fr')
  const editorHtml = await editor.text()
  expect(editorHtml).toContain('Séparez les tags par des virgules.')
  expect(editorHtml).toContain('Enregistrer les tags')
  expect(editorHtml).toContain('class="forge-tag">review<')
  const readonly = await html(viewer, room)
  expect(readonly).toContain('class="forge-tag">finance<')
  expect(readonly).toContain('class="forge-tag">review<')
  expect(readonly).not.toContain('name="tags"')

  const stale = await post(publisher, initial.path, {
    action: initial.action,
    tags: 'replaced-by-stale-form',
    artefactId: crypto.randomUUID(),
  })
  expect(stale).toContain('The change conflicts with the current state.')
  expect(formValue(directAction(stale, 'tags', `${detail}?panel=details`).form, 'tags')).toBe(
    'finance, review',
  )
  const changed = await post(owner, detail, { action: 'tags', tags: 'approved', ...identity })
  expect(formValue(directAction(changed, 'tags', `${detail}?panel=details`).form, 'tags')).toBe('approved')
  const cleared = await post(publisher, detail, { action: 'tags', tags: '', ...identity })
  expect(formValue(directAction(cleared, 'tags', `${detail}?panel=details`).form, 'tags')).toBe('')
  expect(cleared).not.toContain('class="forge-tag"')
  expect(cleared).toContain('<strong>Version 1</strong>')
  const audit = await db
    .prepare(`SELECT member_id, COUNT(*) AS total FROM audit_log
    WHERE artefact_id = ? AND action = 'artefact.tags' GROUP BY member_id`)
    .bind(identity.artefactId)
    .all<{ member_id: string; total: number }>()
  expect(audit.results).toHaveLength(2)
  expect(audit.results).toContainEqual({ member_id: publisherId, total: 2 })
  expect(audit.results.map(({ total }) => total).sort()).toEqual([1, 2])
})

it('finds sparse matches beyond the first candidate window without a continuation', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Sparse catalogue fixture'), 'seed', 'Seed')
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 180)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('memo-%03d', n),
    CASE WHEN n IN (101, 151, 180) THEN 'Weekly report' ELSE 'Memo' END,
    CASE WHEN n % 2 = 0 THEN 'private' ELSE 'public' END,
    current_revision, created_by, created_at, updated_at FROM artefacts, numbers WHERE slug = 'seed'`)
    .run()
  const page = await html(owner, '/artefacts?q=report&view=list')
  expect(Array.from(page.matchAll(/href="\/view\/(memo-\d+)"/g), ([, slug]) => slug)).toEqual([
    'memo-180',
    'memo-151',
    'memo-101',
  ])
  expect(page).not.toContain('cursor=')
})

it('offers a Client continuation after a full scan budget without matches', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Sparse catalogue fixture'), 'weekly-report', 'Weekly report')
  const { groupId } = await createGroup(owner, 'sparse-catalogue', 'Sparse catalogue')
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ?)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('memo-%04d', n), 'Memo',
    'private',
    current_revision, created_by, created_at, updated_at + 1 FROM artefacts, numbers WHERE slug = 'weekly-report'`)
    .bind(catalogueCountLimit)
    .run()
  await db
    .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
    SELECT id, ?, 'reader', created_by, created_at FROM artefacts`)
    .bind(groupId)
    .run()
  const first = await html(owner, '/artefacts?q=report&view=list&visibility=client')
  expect(first).not.toContain('href="/view/weekly-report"')
  const next = /href="([^"]*cursor=[^"]+)"/.exec(first)?.[1]?.replaceAll('&amp;', '&')
  if (!next) throw new Error('Expected catalogue continuation')
  const nextUrl = new URL(next, manage)
  expect(nextUrl.searchParams.get('visibility')).toBe('client')
  nextUrl.searchParams.set('visibility', 'shared')
  await html(owner, nextUrl, 400)
  const second = await html(owner, next)
  expect(second).toContain('href="/view/weekly-report"')
  expect(second).not.toContain('Next page')
})

it('identifies same-title and blank-title artefacts without covers in both catalogue views', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Identity fixtures')
  const samples = [
    ['first-report', 'Report', 'Report'],
    ['second-report', 'Report', 'Report'],
    ['spaced-report', 'Field  report', 'Field  report'],
    ['single-report', 'Field report', 'Field report'],
    ['blank-report', '  ', 'blank-report'],
  ] as const
  for (const [slug, title] of samples) await publish(send, token, slug, title)
  const grid = await html(owner, '/artefacts?view=grid')
  const list = await html(owner, '/artefacts')
  for (const [slug, , label] of samples) {
    // Only a title that repeats, as a browser shows it, needs its slug.
    const about = label !== slug ? `<p class="forge-catalogue-about">${slug}</p>` : ''
    expect(grid).toContain(
      `href="/view/${slug}"><span class="forge-gallery__caption"><span class="forge-gallery__title">${label}</span></span></a><div class="forge-gallery__detail">${about}`,
    )
    expect(list).toContain(`href="/view/${slug}"><span>${label}</span></a>`)
    for (const view of [grid, list]) {
      expect(view).toContain(
        `<a href="/view/${slug}?panel=details" aria-label="Details — ${label}">Details</a>`,
      )
    }
    expect(list).toContain(`<span>${label}</span></a>${about}`)
  }
})

it('uses bounded index seeks for missing and sparse matches in a large catalogue', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Catalogue seed'), slug, 'Exact Élément %_')
  const seed =
    db.prepare(`WITH RECURSIVE numbers(n) AS (SELECT ?1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ?2)
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at)
    SELECT printf('10000000-0000-4000-8000-%012d', n), printf('z-common-%04d', n), 'Generic other title', 'public',
    current_revision, created_by, created_at, updated_at - 1 FROM artefacts, numbers WHERE slug = ?3`)
  await seed.bind(1, catalogueCountLimit - 1, slug).run()
  const withinBudget = await html(owner, '/artefacts?q=missing')
  expect(withinBudget).toContain(`>All access (${catalogueCountLimit.toLocaleString('en')})</option>`)
  expect(withinBudget).not.toContain('cursor=')
  await seed.bind(catalogueCountLimit, catalogueCountLimit, slug).run()
  // A long revocation history must not be walked by the active-link probe, even after ANALYZE.
  await db
    .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 2000)
    INSERT INTO share_links (id, artefact_id, key_hash, key_sealed, created_by, created_at, revoked_at)
    SELECT printf('revoked-%04d', n), id, printf('revoked-hash-%04d', n), 'sealed', created_by, created_at, created_at
    FROM artefacts, numbers WHERE slug = ?`)
    .bind(slug)
    .run()
  await db.prepare('ANALYZE').run()
  let totalReads = 0
  let searchReads = 0
  let calls = 0
  let searchCalls = 0
  const planStatements: D1PreparedStatement[] = []
  const originals = new WeakMap<D1PreparedStatement, { statement: D1PreparedStatement; search: boolean }>()
  const measure = <T>(result: D1Result<T>) => {
    totalReads += result.meta.rows_read
    return result
  }
  function wrap(statement: D1PreparedStatement, sql: string): D1PreparedStatement {
    const search = sql.includes('visibility = ?')
    const wrapped = new Proxy(statement, {
      get(prepared, key) {
        if (key === 'bind')
          return (...args: unknown[]) => {
            if (search) planStatements.push(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args))
            return wrap(prepared.bind(...args), sql)
          }
        if (key === 'all')
          return async () => {
            calls++
            if (search) searchCalls++
            const result = measure(await prepared.all())
            if (search) searchReads += result.meta.rows_read
            return result
          }
        if (key === 'run')
          return async () => {
            calls++
            return measure(await prepared.run())
          }
        if (key === 'first')
          return async (column?: string) => {
            calls++
            const { results } = measure(await prepared.all<Record<string, unknown>>())
            const row = results[0]
            return row ? (column === undefined ? row : row[column]) : null
          }
        if (key === 'raw') throw new Error('Catalogue D1 meter does not support raw results')
        return Reflect.get(prepared, key, prepared)
      },
    })
    originals.set(wrapped, { statement, search })
    return wrapped
  }
  const measured = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql)
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          calls++
          const entries = statements.map((statement) => originals.get(statement))
          const results = await target.batch(
            statements.map((statement, i) => entries[i]?.statement ?? statement),
          )
          for (const [i, result] of results.entries()) {
            measure(result)
            if (entries[i]?.search) searchReads += result.meta.rows_read
          }
          return results
        }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const browsing = runtime({ DB: measured })
  const fetch = (query: string, visibility?: string, sort = 'recent') =>
    browsing(
      `/artefacts?${new URLSearchParams({
        q: query,
        sort,
        ...(visibility ? { visibility } : {}),
      })}`,
      { headers: { Cookie: owner.cookieHeader() } },
    )
  const empty = await fetch('missing')
  expect(empty.status).toBe(200)
  const oversized = await empty.text()
  const continuation = (body: string) =>
    /href="([^"]+)"[^>]*>Next page<\/a>/.exec(body)?.[1]?.replaceAll('&amp;', '&')
  expect(continuation(oversized)).toBeDefined()
  expect(searchCalls).toBe(10)
  expect(calls).toBeLessThan(25)
  expect(
    [
      ...oversized
        .slice(oversized.indexOf('<select name="visibility">'))
        .matchAll(/<option value="(?:|private|team|internal|client|shared|public)"[^>]*>([^<]+)<\/option>/g),
    ].map(([, label]) => label),
  ).toEqual(['All access', 'Private', 'Team', 'Internal', 'Client', 'Share link', 'Public'])
  const emptyReads = totalReads
  const emptySearchReads = searchReads
  expect(emptySearchReads).toBeGreaterThan(0)
  // D1 can meter index and table visits for each artefact and its live member check.
  expect(emptySearchReads).toBeLessThan(4 * catalogueCountLimit + 100)
  expect(emptyReads - emptySearchReads).toBeGreaterThanOrEqual(catalogueCountLimit + 1)
  expect(emptyReads - emptySearchReads).toBeLessThan(4 * (catalogueCountLimit + 1) + 30)
  await seed.bind(catalogueCountLimit + 1, catalogueCountLimit + 500, slug).run()
  totalReads = 0
  searchReads = 0
  const enlarged = await fetch('missing')
  expect(enlarged.status).toBe(200)
  expect(totalReads).toBe(emptyReads)
  expect(searchReads).toBe(emptySearchReads)
  for (const sort of ['recent', 'title']) {
    const body =
      sort === 'recent' ? await enlarged.text() : await (await fetch('missing', undefined, sort)).text()
    const continued = continuation(body)
    if (!continued) throw new Error('Expected to continue past the scan budget')
    calls = 0
    searchCalls = 0
    searchReads = 0
    const deep = await browsing(continued, { headers: { Cookie: owner.cookieHeader() } })
    expect(deep.status).toBe(200)
    expect(await deep.text()).not.toContain('Next page')
    expect(searchCalls).toBe(6)
    expect(calls).toBeLessThan(20)
    expect(searchReads).toBeLessThan(4 * catalogueCountLimit + 100)
  }
  const sparse = await fetch('éLÉMent %_')
  expect(sparse.status).toBe(200)
  expect(await sparse.text()).toContain('Exact Élément %_')
  expect(searchReads - emptySearchReads).toBeLessThan(4 * catalogueCountLimit + 110)
  const filtered = await fetch('', 'internal')
  expect(filtered.status).toBe(200)
  expect(await filtered.text()).toContain('Exact Élément %_')
  const shared = await fetch('exact', 'shared')
  expect(shared.status).toBe(200)
  expect(await shared.text()).toContain('No results.')
  searchReads = 0
  const titleOrder = await fetch('éLÉMent %_', undefined, 'title')
  expect(titleOrder.status).toBe(200)
  expect(await titleOrder.text()).toContain('Exact Élément %_')
  expect(searchReads).toBeLessThan(4 * catalogueCountLimit + 110)
  const plans = (await db.batch<{ detail: string }>(planStatements)).flatMap((result) =>
    result.results.map((row) => row.detail),
  )
  for (const index of ['artefacts_catalogue_recent', 'artefacts_catalogue_title_seek']) {
    expect(plans.some((plan) => plan.startsWith('SEARCH ') && plan.includes(` USING INDEX ${index}`))).toBe(
      true,
    )
  }
  const probes = plans.filter((plan) => plan.includes('share_links'))
  expect(probes.length).toBeGreaterThan(0)
  for (const probe of probes) expect(probe).toContain('share_links_active_artefact')
})

it('restores a revision, copies and revokes share links, then renames and restores the deleted artefact', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Revision publisher')
  await publish(send, token, slug, 'Quarterly report', 1, '<p>Original version</p>')
  await publish(send, token, slug, 'Quarterly report', 1, '<p>Revised version</p>')
  const identity = { artefactId: await artefactId(owner) }
  const history = await html(owner, room)
  const author = await db
    .prepare('SELECT name FROM members WHERE id = (SELECT created_by FROM artefacts WHERE id = ?)')
    .bind(identity.artefactId)
    .first<string>('name')
  expect(history).toContain(` · ${author}</p>`)
  expect(history).toMatch(/<time datetime="[^"]+Z" title="[^"]+ UTC">/)
  const first = await post(owner, detail, { action: 'create-share', label: 'Early readers', ...identity })
  const url = /<code>(https:\/\/read\.forge\.example\/s\/quarterly\/[A-Za-z0-9_-]+\/)<\/code>/.exec(
    first,
  )?.[1]
  if (!url) throw new Error('Expected a share URL in the flash')
  expect(first).toContain(`<p class="forge-secret"><code>${url}</code><button`)
  expect(await html(owner, room)).not.toContain(url)
  const shareId = await db.prepare('SELECT id FROM share_links').first<string>('id')
  if (!shareId) throw new Error('Expected a share link ID')
  const copied = await owner.post(`${detail}/share-links/${shareId}/copy`, identity)
  expect(copied.status).toBe(200)
  expect(copied.headers.get('location')).toBeNull()
  expect(copied.headers.get('cache-control')).toBe('no-store')
  expect(await copied.json()).toEqual({ url })
  expectEntryBody(await (await send(url)).text(), '<p>Revised version</p>')
  await post(owner, detail, { action: 'restore-revision', revision: '1', ...identity })
  expectEntryBody(await (await send(url)).text(), '<p>Original version</p>')
  await post(owner, detail, { action: 'revoke-share', id: shareId, ...identity })
  expect((await send(url)).status).toBe(404)
  await post(owner, detail, { action: 'access', visibility: 'public', internalAccess: 'editor', ...identity })
  await post(owner, detail, { action: 'rename', slug: 'renamed-report', ...identity })
  expect(location(await send(`${read}/a/${slug}/`)).pathname).toBe('/a/renamed-report/')
  await post(owner, redirects, {
    action: 'add',
    fromPrefix: '/a/report-alias/',
    toPrefix: '/a/renamed-report/',
  })
  expect(location(await send(`${read}/a/report-alias/`)).pathname).toBe('/a/renamed-report/')
  expect(await html(owner, redirects)).toContain('/a/report-alias/')
  await post(owner, redirects, {
    action: 'remove',
    fromPrefix: '/a/report-alias/',
    targetId: identity.artefactId,
    targetPath: '',
  })
  expect((await send(`${read}/a/report-alias/`)).status).toBe(404)
  await post(owner, '/artefacts/renamed-report', { action: 'delete', ...identity })
  expect((await send(`${read}/a/renamed-report/`)).status).toBe(404)
  const restore = directAction(namedRow(await html(owner, deleted), 'Quarterly report'), 'restore', deleted)
  expect(formValue(restore.form, 'slug')).toBe('renamed-report')
  expect(formValue(restore.form, 'artefactId')).toBe(identity.artefactId)
  await post(owner, restore.path, {
    action: restore.action,
    slug: formValue(restore.form, 'slug'),
    artefactId: formValue(restore.form, 'artefactId'),
  })
  expectEntryBody(await (await send(`${read}/a/renamed-report/`)).text(), '<p>Original version</p>')
})

it('copies only an active share bound to the current artefact and rejects unsafe requests', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const anonymous = new Browser(send)
  const token = await issueToken(owner, 'Copy publisher')
  await publish(send, token, slug, 'Quarterly report')
  await publish(send, token, 'other-report', 'Other report')
  const identity = { artefactId: await artefactId(owner) }
  const otherIdentity = { artefactId: await artefactId(owner, documentPage('other-report')) }
  const key = 'synthetic-copy-test-key'
  const url = `${read}/s/${slug}/${key}/`
  await post(owner, detail, { action: 'create-share', label: 'Copy test', key, ...identity })
  const shareId = await db
    .prepare('SELECT id FROM share_links WHERE artefact_id = ?')
    .bind(identity.artefactId)
    .first<string>('id')
  if (!shareId) throw new Error('Expected a share link ID')
  const path = `${detail}/share-links/${shareId}/copy`

  for (const origin of [undefined, read, 'https://unrelated.example', 'null']) {
    const response = await owner.request(path, {
      method: 'POST',
      headers: origin ? { origin } : undefined,
      body: new URLSearchParams(identity),
    })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain(key)
  }
  const unauthenticated = await anonymous.post(path, identity)
  expect(unauthenticated.status).not.toBe(200)
  expect(await unauthenticated.text()).not.toContain(key)

  for (const [target, body, status] of [
    [path, otherIdentity, 404],
    [`/artefacts/other-report/share-links/${shareId}/copy`, otherIdentity, 404],
    [`${detail}/share-links/${crypto.randomUUID()}/copy`, identity, 404],
    [`${detail}/share-links/not-a-uuid/copy`, identity, 404],
    [path, { artefactId: 'invalid' }, 400],
    [path, { ...identity, extra: 'unexpected' }, 400],
  ] as const) {
    const response = await owner.post(target, body)
    expect(response.status).toBe(status)
    expect(response.headers.get('location')).toBeNull()
    expect(await response.text()).not.toContain(key)
  }
  const legacy = await owner.post(detail, { action: 'reveal-share', id: shareId, ...identity })
  expect(legacy.status).toBe(400)
  expect(await legacy.text()).not.toContain(key)
  await post(owner, detail, { action: 'rename', slug: 'renamed-copy-test', ...identity })
  const stale = await owner.post(path, identity)
  expect(stale.status).toBe(404)
  expect(await stale.text()).not.toContain(key)
  const renamed = `/artefacts/renamed-copy-test`
  await post(owner, renamed, { action: 'revoke-share', id: shareId, ...identity })
  const revoked = await owner.post(`${renamed}/share-links/${shareId}/copy`, identity)
  expect(revoked.status).toBe(404)
  expect(await revoked.text()).not.toContain(key)
  expect(await html(owner, documentPage('renamed-copy-test'))).not.toContain(url)
})

it('keeps bearer links independent from access and rejects a stale revoke-all count', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Sharing fixture')
  await publish(send, token, slug, 'Quarterly report')
  const identity = { artefactId: await artefactId(owner) }
  const canonical = `${read}/a/${slug}/`
  const setAccess = (visibility: string, internalAccess: string) =>
    post(owner, detail, { action: 'access', visibility, internalAccess, ...identity })
  const key = 'synthetic-sample-key'
  const firstUrl = `${read}/s/${slug}/${key}/`
  expect(await setAccess('public', 'editor')).not.toContain('data-secret-flash=""')
  expect(await setAccess('private', 'none')).not.toContain('data-secret-flash=""')
  expect(await html(owner, room)).not.toContain('value="revoke-all"')
  await post(owner, detail, { action: 'create-share', label: 'Review', key, ...identity })
  const staleForm = openedSheet(await html(owner, room), 'Disable all links', `${detail}?panel=share`)
  const stale = formValue(staleForm.form, 'confirmedCount')
  expect(stale).toBe('1')
  const second = await post(owner, detail, { action: 'create-share', label: 'Archive', ...identity })
  const secondUrl = /<code>(https:\/\/read\.forge\.example\/s\/quarterly\/[^<]+)<\/code>/.exec(second)?.[1]
  if (!secondUrl) throw new Error('Expected the new link to be shown once')

  expect(await setAccess('public', 'reader')).not.toContain('data-secret-flash=""')
  expectEntryBody(await (await send(canonical)).text(), '<h1>Report</h1>')
  expect(await setAccess('private', 'none')).not.toContain('data-secret-flash=""')
  const staleResult = await post(owner, detail, { action: 'revoke-all', confirmedCount: stale, ...identity })
  expect(staleResult).toContain('No links were disabled. Active share links: 2.')
  expect(staleResult).toContain('Review')
  expect(staleResult).toContain('Archive')
  expect(staleResult).not.toContain(key)
  for (const url of [firstUrl, secondUrl]) expectEntryBody(await (await send(url)).text(), '<h1>Report</h1>')

  await setAccess('public', 'reader')
  const currentForm = openedSheet(await html(owner, room), 'Disable all links', `${detail}?panel=share`)
  const current = formValue(currentForm.form, 'confirmedCount')
  expect(current).toBe('2')
  await post(owner, detail, { action: 'revoke-all', confirmedCount: current, ...identity })
  for (const url of [firstUrl, secondUrl]) expect((await send(url)).status).toBe(404)
  expectEntryBody(await (await send(canonical)).text(), '<h1>Report</h1>')
})

it('marks the entry and head, restores older versions only, and keeps long messages readable', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const viewer = await idp.signedIn(send, 'version-reader')
  const token = await issueToken(owner, 'Version publisher')
  await publish(send, token, slug, 'Quarterly report', 2)
  await publish(send, token, slug, 'Quarterly report', 2)
  const identity = { artefactId: await artefactId(owner) }
  await post(owner, detail, {
    action: 'access',
    visibility: 'private',
    internalAccess: 'reader',
    ...identity,
  })
  const message = `${'x'.repeat(200)} tail`
  await db
    .prepare('UPDATE revisions SET message = ? WHERE artefact_id = ? AND number = 2')
    .bind(message, identity.artefactId)
    .run()
  const document = await html(owner, room)
  expect(document.match(/forge-badge--entry/g)).toHaveLength(1)
  expect(document).toMatch(
    /<code>index\.html<\/code><\/a> <span class="forge-badge forge-badge--entry">Entry page/,
  )
  expect(document).toMatch(
    /<code>https:\/\/read\.forge\.example\/a\/quarterly\/<\/code><button[^>]*data-copy=""[^>]*hidden="">Copy team link/,
  )
  const current = /<section\b[^>]*>\s*<h3>Current revision<\/h3>(.*?)<\/section>/s.exec(document)?.[1]
  expect(current).toBeDefined()
  expect(current).toContain('Version 2')
  expect(current).not.toContain('value="restore-revision"')
  expect(current).toContain(`<summary>Full message</summary><p>${message}</p>`)
  const timeline = Array.from(
    document.matchAll(/<li class="forge-version">(.*?)<\/li>/gs),
    (match) => match[1],
  )
  expect(timeline).toHaveLength(1)
  expect(timeline[0]).toContain('Version 1')
  expect(timeline[0]).not.toContain('forge-badge--current')
  expect(timeline[0]).toContain('value="restore-revision"')
  expect(await html(viewer, room)).not.toContain('value="restore-revision"')
})

it.each(['en', 'fr'] as const)(
  'presents the effective audience and sharing controls according to access in %s',
  async (locale) => {
    const french = locale === 'fr'
    const send = runtime({ LOCALE: locale })
    const idp = mockProvider()
    const owner = await idp.signedIn(send, admin)
    const reader = await idp.signedIn(send, 'detail-reader')
    const token = await issueToken(owner, 'Detail publisher')
    const entry = '<h1>Quarterly report</h1>'
    const entryPath = 'report/overview.html'
    const canonical = `${read}/a/${slug}/${entryPath}`
    await publish(send, token, slug, 'Quarterly report', 1, entry, entryPath)
    const group = await createGroup(owner, 'review-team', 'Review team')
    const identity = { artefactId: await artefactId(owner) }
    await post(owner, detail, {
      action: 'access',
      visibility: 'private',
      internalAccess: 'reader',
      groups: '',
      groupChoice: `review-team ${group.groupId}`,
      groupAccess: 'reader',
      grantSnapshot: formValue(await html(owner, room), 'grantSnapshot'),
      ...identity,
    })
    const label = 'Synthetic confidential label'
    const key = 'synthetic-detail-share-key'
    const secret = `${read}/s/${slug}/${key}/`
    expect(await post(owner, detail, { action: 'create-share', label, key, ...identity })).toContain(secret)

    const manager = await html(owner, room)
    const nonManager = await html(reader, room)
    const count = french ? '1 lien de partage actif' : '1 active share link'
    const restricted = french
      ? 'Seules les personnes connectées qui ont accès à ce document peuvent ouvrir ce lien. Il montre la version actuelle.'
      : 'Only signed-in people who have access to this document can open this link. It shows the current revision.'
    const publicExplanation = french
      ? 'Ce document est public : tout le monde peut ouvrir ce lien et lire la version actuelle.'
      : 'This document is public: anyone can open this link and read the current revision.'
    for (const document of [manager, nonManager]) {
      expect(document).toContain(`<code>${canonical}</code><button`)
      expect(document).toContain(french ? 'Lien pour l’équipe' : 'Team link')
      expect(document).toContain(count)
      expect(document).toContain(french ? 'Votre accès' : 'Your access')
      expect(document).toContain(french ? 'Accès interne' : 'Internal access')
      expect(document).toContain('review-team')
      expect(document).toContain(restricted)
      expect(document).not.toContain(secret)
      expect(document).not.toContain(key)
    }
    expect(manager).toContain(
      french ? '<dt>Votre accès</dt><dd>Gestionnaire</dd>' : '<dt>Your access</dt><dd>Manager</dd>',
    )
    expect(nonManager).toContain(
      french ? '<dt>Votre accès</dt><dd>Lecteur</dd>' : '<dt>Your access</dt><dd>Reader</dd>',
    )
    expect(manager).toContain(french ? 'Modifier l’accès des groupes' : 'Change group access')
    expect(manager).toContain(french ? 'Réglages avancés' : 'Advanced settings')
    expect(manager).toContain(`<strong>${label}</strong>`)
    expect(manager).toContain(french ? 'Copier le lien' : 'Copy link')
    expect(manager).toMatch(new RegExp(`<button[^>]*data-copy-share="${detail}/share-links/[^"]+/copy"`))
    expect(manager).toContain(`data-artefact-id="${identity.artefactId}"`)
    expect(manager).toContain('value="revoke-share"')
    expect(manager).toMatch(
      new RegExp(
        `<details[^>]*>\\s*<summary>${french ? 'Créer un lien de partage' : 'Create a share link'}</summary>[\\s\\S]*?value="create-share"`,
      ),
    )
    expect(nonManager).not.toContain(label)
    expect(nonManager).not.toMatch(/value="(?:create-share|revoke-share|revoke-all|access)"/)
    expect(nonManager).not.toContain('data-copy-share="')
    expect(nonManager).not.toContain('/share-links/')
    expect(nonManager).not.toContain(french ? 'Modifier l’accès des groupes' : 'Change group access')

    await post(owner, detail, {
      action: 'access',
      visibility: 'public',
      internalAccess: 'reader',
      groups: 'review-team reader',
      grantSnapshot: formValue(manager, 'grantSnapshot'),
      ...identity,
    })
    for (const browser of [owner, reader]) {
      const document = await html(browser, room)
      expect(document).toContain(publicExplanation)
      expect(document).not.toContain(restricted)
    }
    const response = await send(canonical)
    expect(response.status).toBe(200)
    expectEntryBody(await response.text(), entry)
  },
)

it('keeps revision authorship separate from later changes and counts all revision files despite a cursor', async () => {
  const send = runtime()
  const idp = mockProvider()
  const alice = await idp.signedIn(send, admin, { userinfo: { name: 'Alice Example' } })
  const bob = await idp.signedIn(send, 'bob', { userinfo: { name: 'Bob Example' } })
  const token = await issueToken(alice, 'Alice publisher')
  await publish(send, token, slug, 'Quarterly report')
  const id = await artefactId(alice)
  const publishedAt = Date.UTC(2025, 0, 1)
  await db.batch([
    db.prepare('UPDATE revisions SET created_at = ? WHERE artefact_id = ?').bind(publishedAt, id),
    db.prepare('UPDATE artefacts SET updated_at = ? WHERE id = ?').bind(publishedAt, id),
  ])
  await post(bob, detail, { action: 'tags', tags: 'review', artefactId: id })
  const cursor = base64url.encode(JSON.stringify([id, 1, 'index.html']))
  const document = await html(bob, `${room}&files=${cursor}`)
  const current = /<h3>Current revision<\/h3>(.*?)<\/section>/s.exec(document)?.[1]
  expect(current).toMatch(
    /<strong>Version 1<\/strong><p class="forge-detail__meta"><time datetime="2025-01-01T00:00:00\.000Z"[^>]*>[^<]+<\/time> · Alice Example · 1 file<\/p>/,
  )
  const changedAt = /<dt>Updated<\/dt><dd><time datetime="([^"]+)"/.exec(document)?.[1]
  expect(Date.parse(changedAt ?? '')).toBeGreaterThan(publishedAt)
  expect(current).not.toContain('Bob Example')
  expect(document).not.toContain('200+ files')
})

it('confirms deletion and purge with separate forms for each deleted artefact', async () => {
  const send = runtime({ LOCALE: 'fr' })
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Confirmation fixture')
  for (const [name, title] of [
    ['confirm-first', 'confirm-first'],
    ['confirm-second', 'confirm-second'],
    ['confirm-blank', '  '],
  ]) {
    const path = `/artefacts/${name}`
    await publish(send, token, name, title)
    const panels = sheets(await html(owner, documentPage(name)))
    expect(panels.map(({ action }) => action)).toEqual(['rename', 'archive', 'delete'])
    const sheet = panels[2]
    expect(sheet.contents).toContain(`Supprimer « ${name} » ?`)
    expect(sheet.contents).toContain('ses liens de partage cessent de fonctionner')
    expect(sheet.contents).toContain('pendant 30 jours')
    expect(sheet.form).toContain('>Annuler</button>')
    await post(owner, path, { action: sheet.action, artefactId: formValue(sheet.form, 'artefactId') })
    expect((await owner.request(documentPage(name))).status).toBe(404)
  }
  const document = await html(owner, deleted)
  expect(document).toContain(
    '<div class="forge-notice forge-notice--warn" role="alert"><span class="forge-sr-only">Avertissement: </span><p>La purge est irréversible.',
  )
  expect(sheets(document)).toHaveLength(3)
  for (const name of ['confirm-blank', 'confirm-first', 'confirm-second']) {
    const row = bodyRows(document).find((entry) =>
      entry.includes(`<code class="forge-admin-meta">${name}</code>`),
    )
    if (!row) throw new Error(`Missing row for ${name}`)
    const panel = openedSheet(row, 'Purger…', deleted)
    expect(panel.action).toBe('purge')
    expect(panel.contents).toContain(`Purger « ${name} » ?`)
    expect(panel.contents).toContain(`Adresse du document : ${name}. La purge est irréversible`)
    expect(panel.form).toContain('>Purger définitivement</button>')
    expect(formValue(panel.form, 'slug')).toBe(name)
    const restore = directAction(row, 'restore', deleted)
    expect(formValue(panel.form, 'id')).toBe(formValue(restore.form, 'artefactId'))
    await post(owner, panel.path, {
      action: panel.action,
      slug: formValue(panel.form, 'slug'),
      id: formValue(panel.form, 'id'),
    })
    expect(await html(owner, deleted)).not.toContain(name)
  }
})

it('continues an interrupted purge after its artefact row has already been removed', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Purge fixture')
  await publish(send, token, slug, 'Purge this artefact', 65)
  const before = await blobs.list({ prefix: 'blobs/' })
  expect(before.objects).toHaveLength(65)
  await post(owner, detail, { action: 'delete', artefactId: await artefactId(owner) })
  const panel = openedSheet(namedRow(await html(owner, deleted), 'Purge this artefact'), 'Purge…', deleted)
  const id = formValue(panel.form, 'id')
  expect(formValue(panel.form, 'slug')).toBe(slug)
  const intermediate = await post(owner, panel.path, {
    action: panel.action,
    id,
    slug: formValue(panel.form, 'slug'),
  })
  expect(intermediate).toContain('Resume purge')
  expect(namedRow(intermediate, slug)).not.toContain('popovertarget')
  const resume = directAction(intermediate, 'purge', deleted)
  expect(resume.form).toContain('>Resume purge</button>')
  expect(formValue(resume.form, 'id')).toBe(id)
  expect(formValue(resume.form, 'slug')).toBe(slug)
  expect(intermediate).toContain(`<td title="${slug}"><code class="forge-admin-meta">${slug}</code>`)
  expect(intermediate).not.toContain('Restore document')
  expect((await blobs.list({ prefix: 'blobs/' })).objects).toHaveLength(1)
  const finished = await post(owner, resume.path, {
    action: resume.action,
    id: formValue(resume.form, 'id'),
    slug: formValue(resume.form, 'slug'),
  })
  expect(finished).toContain('Document permanently purged.')
  expect(finished).not.toContain('Resume purge')
  expect((await blobs.list({ prefix: 'blobs/' })).objects).toHaveLength(0)
})

function section(document: string, id: string) {
  const match = new RegExp(`<section id="${id}"[^>]*>(.*?)</section>`, 's').exec(document)?.[1]
  if (!match) throw new Error(`No ${id} section`)
  return match
}

function bodyRows(markup: string) {
  return Array.from(markup.matchAll(/<tr><td(?:\s|>).*?<\/tr>/gs), ([row]) => row)
}

function namedRow(markup: string, value: string) {
  const row = bodyRows(markup).find((entry) => entry.includes(value))
  if (!row) throw new Error(`No row for ${value}`)
  return row
}

it('keeps same-role invite rows distinct and binds each revoke trigger to its own record', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin, { userinfo: { name: 'Alice Example' } })
  const expires = Date.UTC(2099, 0, 2, 3, 4)
  const first = /<code>[^<]+\/invite\/([^<]+)<\/code>/.exec(
    await post(owner, members, { action: 'create-invite', role: 'member', affiliation: 'external' }),
  )?.[1]
  if (!first) throw new Error('Expected the first invite secret in its flash')
  const id = await hashSecret(first)
  await db.prepare('UPDATE invites SET expires_at = ? WHERE token_hash = ?').bind(expires, id).run()
  await post(owner, members, { action: 'create-invite', role: 'member', affiliation: 'external' })
  const invites = section(await html(owner, members), 'invites')
  const rows = bodyRows(invites)
  expect(rows).toHaveLength(2)
  const revocations = rows.map((row) => openedSheet(row, 'Revoke', members))
  expect(revocations.every(({ action }) => action === 'revoke-invite')).toBe(true)
  expect(new Set(revocations.map(({ form }) => formValue(form, 'id'))).size).toBe(2)
  const row = namedRow(invites, new Date(expires).toISOString())
  expect(row).toContain('By Alice Example')
  const sheet = openedSheet(row, 'Revoke', members)
  expect(sheet.action).toBe('revoke-invite')
  expect(sheet.contents).toContain('Alice Example')
  expect(formValue(sheet.form, 'id')).toBe(id)
  const updated = section(await post(owner, members, { action: sheet.action, id }), 'invites')
  expect(bodyRows(updated)).toHaveLength(1)
  expect(updated).not.toContain(new Date(expires).toISOString())
  expect(updated).not.toContain(first)
})

it('groups only humans and submits each row’s own role and confirmation sheets', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin, { userinfo: { name: 'Alice Example' } })
  const initial = await html(owner, members)
  for (const id of ['pending', 'invites', 'removed']) {
    const empty = section(initial, id)
    expect(empty).toContain('class="forge-empty"')
    expect(empty).not.toContain('<table')
  }
  const now = Date.now()
  const seed = db.prepare(`INSERT INTO members (id, kind, name, email, role, status, created_at, removed_at)
    VALUES (?, ?, ?, ?, 'publisher', ?, ?, ?)`)
  const fixtures = [
    ['human', 'Bob', 'pending'],
    ['human', 'Carol', 'pending'],
    ['human', 'Dave', 'active'],
    ['human', 'Eve', 'active'],
    ['human', 'Fran', 'removed'],
    ['bot', 'Synthetic bot', 'active'],
  ].map(([kind, name, status]) => ({ id: crypto.randomUUID(), kind, name, status }))
  await db.batch(
    fixtures.map(({ id, kind, name, status }) =>
      seed.bind(
        id,
        kind,
        name,
        `${name.toLowerCase().replace(' ', '-')}@example.test`,
        status,
        now,
        status === 'removed' ? now : null,
      ),
    ),
  )
  const identities = db.prepare(`INSERT INTO identities
    (provider, subject, member_id, email_verified, last_login_at) VALUES ('example-idp', ?, ?, 1, ?)`)
  await db.batch(
    fixtures.filter(({ kind }) => kind === 'human').map(({ id }) => identities.bind(id, id, now)),
  )
  await post(owner, members, { action: 'create-invite', role: 'member', affiliation: 'internal' })
  const document = await html(owner, members)
  const scopes = ['pending', 'active', 'removed'].map((id) => section(document, id))
  expect(scopes.map((scope) => bodyRows(scope).length)).toEqual([2, 3, 1])
  expect(document).not.toMatch(/<th\b[^>]*\bforge-member-email-cell\b/)
  for (const scope of scopes) {
    for (const row of bodyRows(scope)) {
      const cells = [...row.matchAll(/<td\b[^>]*>/g)].map(([cell]) => cell)
      expect(cells.map((cell) => /\bforge-member-email-cell\b/.test(cell))).toEqual(
        cells.map((_, index) => index === 1),
      )
    }
  }
  expect(document).not.toContain('Synthetic bot')
  const self = namedRow(scopes[1], 'Alice Example')
  expect(self).toContain('>You</span>')
  expect(self).not.toMatch(/<form|<button/)
  const header = /<header class="forge-page-head">(.*?)<\/header>/s.exec(document)?.[1] ?? ''
  const inviteSheet = openedSheet(header, 'Invite someone', members)
  expect(inviteSheet.action).toBe('create-invite')
  expect(inviteSheet.form).toMatch(/<select[^>]*name="role".*?<option value="admin">/s)
  expect(inviteSheet.form).toMatch(/<select[^>]*name="affiliation".*?<option value="external">/s)
  const inviteRow = namedRow(section(document, 'invites'), 'Alice Example')
  expect(inviteRow).not.toContain('forge-member-email-cell')
  const revoke = openedSheet(inviteRow, 'Revoke', members)
  expect(revoke.action).toBe('revoke-invite')
  expect(formValue(revoke.form, 'id')).toBe(await listedId(owner, members, 'revoke-invite'))
  for (const { id, kind, name, status } of fixtures) {
    if (kind === 'bot') continue
    const scope = status === 'pending' ? scopes[0] : status === 'active' ? scopes[1] : scopes[2]
    const row = namedRow(scope, `<strong dir="auto">${name}</strong>`)
    expect(row).toContain(`datetime="${new Date(now).toISOString()}"`)
    expect(row).toContain(`${name.toLowerCase()}@example.test`)
    expect(row).toContain('>example-idp</td>')
    const stored = db.prepare('SELECT role, status FROM members WHERE id = ?').bind(id)
    if (status === 'removed') {
      expect(sheets(row)).toHaveLength(0)
      expect(row).toContain('>Member<')
      expect(row).toContain('name="action" value="reinstate"')
      expect(formValue(row, 'id')).toBe(id)
      await post(owner, members, { action: 'admit', role: 'member', affiliation: 'external', id })
      expect(await stored.first()).toEqual({ role: 'publisher', status: 'removed' })
      await post(owner, members, { action: 'reinstate', id })
      expect(await stored.first()).toEqual({ role: 'publisher', status: 'active' })
      continue
    }
    const edit = openedSheet(row, status === 'pending' ? 'Approve' : 'Change role', members)
    const remove = openedSheet(row, status === 'pending' ? 'Refuse' : 'Remove', members)
    expect(edit.kind).toBe('dialog')
    expect(edit.action).toBe(status === 'pending' ? 'admit' : 'role')
    expect(edit.form).toMatch(/<option value="member" selected[^>]*>/)
    expect(remove.kind).toBe('alertdialog')
    expect(remove.action).toBe('remove')
    expect(remove.contents).toContain(name)
    expect(formValue(edit.form, 'id')).toBe(id)
    expect(formValue(remove.form, 'id')).toBe(id)
    expect(formValue(remove.form, 'expect')).toBe(status)
    if (name === 'Bob') {
      await post(owner, members, { action: 'reinstate', id })
      expect(await stored.first()).toEqual({ role: 'publisher', status: 'pending' })
    }
    if (name === 'Carol' || name === 'Eve') {
      const notice = await post(owner, members, {
        action: remove.action,
        id: formValue(remove.form, 'id'),
        expect: formValue(remove.form, 'expect'),
      })
      expect(notice).toContain(status === 'pending' ? 'Request refused.' : 'Member access removed.')
      expect(await stored.first()).toEqual({ role: 'publisher', status: 'removed' })
    } else {
      if (edit.action === 'admit') {
        await post(owner, members, { action: edit.action, id, role: 'member', affiliation: 'external' })
        expect(await stored.first()).toEqual({ role: 'viewer', status: 'active' })
      } else {
        const change = openedSheet(row, 'Change affiliation', members)
        expect(formValue(change.form, 'id')).toBe(id)
        await post(owner, members, { action: change.action, id, affiliation: 'external' })
        expect(await stored.first()).toEqual({ role: 'viewer', status: 'active' })
      }
    }
  }
})

it('refuses stale member removal forms without changing access, credentials or audit', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .prepare(`INSERT INTO members (id, kind, name, role, status, created_at)
    VALUES (?, 'human', 'Bob', 'publisher', 'pending', ?)`)
    .bind(id, now)
    .run()
  const refuse = openedSheet(
    namedRow(section(await html(owner, members), 'pending'), 'Bob'),
    'Refuse',
    members,
  )
  await post(owner, members, { action: 'admit', id, role: 'member', affiliation: 'internal' })
  await db
    .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
    VALUES (?, ?, 'Synthetic credential', 'synthetic', ?, ?)`)
    .bind(crypto.randomUUID(), id, id, now)
    .run()
  const memberState = db.prepare('SELECT status, removed_at FROM members WHERE id = ?').bind(id)
  const tokenState = db.prepare('SELECT revoked_at FROM api_tokens WHERE member_id = ?').bind(id)
  const audit = db
    .prepare(`SELECT COUNT(*) AS total FROM audit_log
    WHERE action = 'member.remove' AND json_extract(detail_json, '$.id') = ?`)
    .bind(id)
  const submit = (panel: { form: string; action: string }) =>
    post(owner, members, {
      action: panel.action,
      id: formValue(panel.form, 'id'),
      expect: formValue(panel.form, 'expect'),
    })
  expect(await submit(refuse)).toContain('Member action not allowed')
  expect(await memberState.first()).toEqual({ status: 'active', removed_at: null })
  expect(await tokenState.first()).toEqual({ revoked_at: null })
  expect(await audit.first()).toEqual({ total: 0 })

  const remove = openedSheet(
    namedRow(section(await html(owner, members), 'active'), 'Bob'),
    'Remove',
    members,
  )
  await post(owner, members, { action: 'remove', id })
  const removed = await memberState.first()
  const revoked = await tokenState.first()
  expect(removed).toEqual({ status: 'removed', removed_at: expect.any(Number) })
  expect(revoked).toEqual({ revoked_at: expect.any(Number) })
  expect(await audit.first()).toEqual({ total: 1 })
  expect(await submit(remove)).toContain('Member action not allowed')
  expect(await memberState.first()).toEqual(removed)
  expect(await tokenState.first()).toEqual(revoked)
  expect(await audit.first()).toEqual({ total: 1 })
})

it('links each opener independently even for identical fields and non-UUID values', () => {
  const render = (value: string, label: string, confirmation: boolean) =>
    Action({
      path: redirects,
      action: 'remove',
      label,
      fields: { fromPrefix: value },
      ...(confirmation
        ? {
            confirm: {
              title: label,
              body: 'This removes the prefix.',
              label,
              cancel: 'Cancel',
            },
          }
        : { sheet: { title: label, label, cancel: 'Cancel' } }),
    }).toString()
  const document =
    render('/a/old/', 'First', true) + render('/a/old/', 'Second', true) + render('/a/OLD/', 'Third', false)
  expect(sheets(document)).toHaveLength(3)
  for (const [label, value] of [
    ['First', '/a/old/'],
    ['Second', '/a/old/'],
    ['Third', '/a/OLD/'],
  ]) {
    const panel = openedSheet(document, label, redirects)
    expect(panel.contents).toContain(`>${label}</h2>`)
    expect(panel.action).toBe('remove')
    expect(formValue(panel.form, 'fromPrefix')).toBe(value)
  }
  for (const [name, initials] of [
    ['👩🏿‍💻 Example Name', '👩🏿‍💻E'],
    ['ليلى أحمد', 'لأ'],
    ['  ', '—'],
  ]) {
    expect(Avatar({ name }).toString()).toContain(`aria-hidden="true" dir="auto">${initials}</span>`)
  }
})

it('paginates the four sections independently with capped counts and no per-row queries', async () => {
  const owner = await mockProvider().signedIn(runtime(), admin)
  const ownerId = await db
    .prepare('SELECT id FROM members WHERE email = ?')
    .bind(`${admin}@example.test`)
    .first<string>('id')
  if (!ownerId) throw new Error('Expected an authenticated administrator')
  const now = Date.now()
  const memberKey = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  const inviteKey = (index: number) => String(index).padStart(43, '0')
  await db.batch([
    db
      .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 600),
      buckets(k, status) AS (VALUES (0, 'pending'), (1, 'active'), (2, 'removed'), (3, 'active'))
      INSERT INTO members (id, kind, name, role, status, created_at, removed_at)
      SELECT printf('00000000-0000-4000-8000-%012d', n * 10 + k),
      CASE k WHEN 3 THEN 'bot' ELSE 'human' END, printf('Person %d-%d', k, n), 'viewer',
      status, ?1, CASE status WHEN 'removed' THEN ?1 END FROM numbers, buckets`)
      .bind(now),
    db
      .prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 600)
      INSERT INTO invites (token_hash, role, created_by, created_at, expires_at)
      SELECT printf('%043d', n), 'viewer', ?, ?, ? FROM numbers`)
      .bind(ownerId, now, now + 86_400_000),
  ])
  const reads: { limit: unknown; rows: number; rowsRead: number }[] = []
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  function instrument(statement: D1PreparedStatement, args: unknown[] = []) {
    const proxy: D1PreparedStatement = new Proxy(statement, {
      get(target, key) {
        if (key === 'bind') return (...values: unknown[]) => instrument(target.bind(...values), values)
        if (key === 'first' || key === 'all')
          return async (column?: string) => {
            const result = await target.all<Record<string, unknown>>()
            reads.push({ limit: args.at(-1), rows: result.results.length, rowsRead: result.meta.rows_read })
            return key === 'all'
              ? result
              : ((column ? result.results[0]?.[column] : result.results[0]) ?? null)
          }
        throw new Error(`Unexpected Members statement method: ${String(key)}`)
      },
    })
    originals.set(proxy, statement)
    return proxy
  }
  const measured = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => instrument(target.prepare(sql))
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(
            statements.map((statement) => originals.get(statement) ?? statement),
          )
          for (const result of results)
            reads.push({ limit: undefined, rows: result.results.length, rowsRead: result.meta.rows_read })
          return results
        }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const cursors = {
    pendingAfter: memberKey(10),
    after: memberKey(21),
    inviteAfter: inviteKey(3),
    removedAfter: memberKey(42),
  }
  const request = (keys: typeof cursors) =>
    runtime({ DB: measured })(`${members}?${new URLSearchParams(keys)}`, {
      headers: { Cookie: owner.cookieHeader() },
    })
  const small = await request({
    pendingAfter: memberKey(5980),
    after: memberKey(5981),
    inviteAfter: inviteKey(598),
    removedAfter: memberKey(5982),
  })
  expect(small.status).toBe(200)
  const smallPage = await small.text()
  for (const id of ['pending', 'active', 'removed', 'invites']) {
    const size = bodyRows(section(smallPage, id)).length
    expect(size).toBeGreaterThan(0)
    expect(size).toBeLessThan(4)
  }
  const smallReadCount = reads.length
  reads.length = 0
  const result = await request(cursors)
  expect(result.status).toBe(200)
  const document = await result.text()
  expect(reads).toHaveLength(smallReadCount)
  const pages = reads.filter(({ limit }) => limit === 51)
  expect(pages.map(({ rows, rowsRead }) => [rows, rowsRead > 0])).toEqual(
    Array.from({ length: 4 }, () => [51, true]),
  )
  const counts = reads.filter(({ limit }) => limit === 101).sort((a, b) => a.rows - b.rows)
  expect(counts.map(({ limit, rows }) => [limit, rows])).toEqual([
    [101, 1],
    [101, 3],
  ])
  const sections = [
    ['pending', 'pendingAfter', memberKey(20), memberKey(510)],
    ['active', 'after', memberKey(31), memberKey(521)],
    ['invites', 'inviteAfter', inviteKey(4), inviteKey(53)],
    ['removed', 'removedAfter', memberKey(52), memberKey(542)],
  ] as const
  for (const [name, param, first, last] of sections) {
    const scope = section(document, name)
    expect(scope).toMatch(/<h2[^>]*>[^<]+ \(100\+\)<\/h2>/)
    const rows = bodyRows(scope)
    expect(rows).toHaveLength(50)
    expect(formValue(rows[0], 'id')).toBe(first)
    expect(formValue(rows[49], 'id')).toBe(last)
    const href = /<a class="forge-page-link" href="([^"]+)"/.exec(scope)?.[1]
    if (!href) throw new Error(`No next link for ${name}`)
    const next = new URL(href.replaceAll('&amp;', '&'), manage)
    expect(next.hash).toBe(`#${name}`)
    expect(Object.fromEntries(next.searchParams)).toEqual({ ...cursors, [param]: last })
    const following = await html(owner, next)
    for (const [other, , otherFirst] of sections) {
      const nextFirst = formValue(bodyRows(section(following, other))[0], 'id')
      if (name === other) expect(nextFirst > last).toBe(true)
      else expect(nextFirst).toBe(otherFirst)
    }
  }
})

it('localizes share creation metadata and keeps one visible copy of folded table metadata', async () => {
  const send = runtime({ LOCALE: 'fr' })
  const owner = await mockProvider().signedIn(send, admin)
  const token = await issueToken(owner, 'Jeton de publication')
  const title = 'Rapport trimestriel'
  const label = 'Partage pour les lecteurs'
  await publish(send, token, slug, title)
  const artefactIdValue = await artefactId(owner)
  await post(owner, detail, { action: 'create-share', label, artefactId: artefactIdValue })
  const createdAt = Date.UTC(2025, 1, 3, 4, 5)
  await db.prepare('UPDATE share_links SET created_at = ?').bind(createdAt).run()
  const lastUsedAt = Date.UTC(2025, 2, 4, 5, 6)
  await db
    .prepare('UPDATE api_tokens SET created_at = ?, last_used_at = ?, revoked_at = ?')
    .bind(createdAt, lastUsedAt, Date.UTC(2025, 3, 5, 6, 7))
    .run()

  const created = `<time datetime="2025-02-03T04:05:00.000Z" title="3 févr. 2025, 04:05 UTC">03/02/2025</time>`
  const lastUsed = `<time datetime="2025-03-04T05:06:00.000Z" title="4 mars 2025, 05:06 UTC">04/03/2025</time>`
  const fold = (value: string, label?: string) => `${label ? `<strong>${label}: </strong>` : ''}${value}`
  function expectRow(
    document: string,
    primary: string,
    headings: string[],
    copies: string[],
    cells: string[],
  ) {
    for (const heading of headings) {
      expect(document).toContain(`<th scope="col" class="forge-col--folded">${heading}</th>`)
    }
    const row = namedRow(document, primary)
    // Without CSS the hidden copies do not render; the heading and the column cells still do.
    const mobile = copies.map((copy) => `<span class="forge-fold" hidden="">${copy}</span>`).join('')
    expect(row).toContain(`${primary}${mobile}</td>${cells.join('')}`)
  }
  const column = (value: string) => `<td class="forge-col--folded">${value}</td>`

  const sharePage = await html(owner, room)
  expect(sharePage).toContain(`<strong>${label}</strong>`)
  expect(sharePage).toContain(`Créé le ${created} par `)
  expect(sharePage).toContain(
    'Toute personne qui a un lien de partage peut lire le document et ses mises à jour, jusqu’à ce que ce lien soit désactivé. Il ne montre ni les commentaires ni les détails.',
  )
  const prefix = `<code>${token.slice(0, 12)}…</code>`
  const revoked =
    '<span class="forge-badge forge-badge--muted">Révoqué</span><small class="forge-admin-meta">Révoqué le <time datetime="2025-04-05T06:07:00.000Z" title="5 avr. 2025, 06:07 UTC">05/04/2025</time></small>'
  expectRow(
    await html(owner, tokens),
    '<td title="Jeton de publication"><strong>Jeton de publication</strong>',
    ['Préfixe du jeton', 'Créé le', 'Dernière utilisation', 'État'],
    [prefix, fold(created, 'Créé le'), fold(lastUsed, 'Dernière utilisation'), revoked],
    [column(prefix), column(created), column(lastUsed), column(revoked)],
  )
  const email = `${admin}@example.test`
  const member = namedRow(section(await html(owner, members), 'active'), email)
  expect(member).toContain(`<td class="forge-col--folded forge-member-email-cell">${email}</td>`)
  expect(member).toContain(`hidden="">${email}</span>`)
  for (const [label, value] of [
    ['Fournisseur', 'team'],
    ['Rôle', 'Administrateur'],
    ['Affiliation', 'Interne'],
  ]) {
    expect(member).toContain(column(value))
    expect(member).toContain(`${fold(value, label)}</span>`)
  }

  await post(owner, detail, { action: 'delete', artefactId: artefactIdValue })
  await db.prepare('UPDATE artefacts SET deleted_at = ? WHERE id = ?').bind(createdAt, artefactIdValue).run()
  const code = `<code class="forge-admin-meta">${slug}</code>`
  const status = '<span class="forge-badge forge-badge--muted">Délai de restauration expiré</span>'
  expectRow(
    await html(owner, deleted),
    `<td title="${title}"><strong>${title}</strong>${code}`,
    ['Supprimé le', 'État'],
    [fold(created, 'Supprimé le'), status],
    [column(created), column(status)],
  )

  // Four documents share one title, and two of their purges were interrupted: every row and every
  // confirmation still names its own document.
  for (const address of ['second', 'third', 'fourth'])
    await db
      .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
          updated_at, owner_id, deleted_at)
        SELECT ?1, ?1, title, visibility, current_revision, created_by, created_at, updated_at, owner_id,
          deleted_at FROM artefacts WHERE id = ?2`)
      .bind(address, artefactIdValue)
      .run()
  await db
    .prepare(
      "INSERT INTO artefact_purges (slug, artefact_id) VALUES ('third', 'third'), ('fourth', 'fourth')",
    )
    .run()
  const rows = bodyRows(await html(owner, deleted)).filter((entry) => entry.includes(title))
  expect(rows).toHaveLength(4)
  for (const entry of rows)
    expect(entry).toContain(`<code class="forge-admin-meta">${formValue(entry, 'slug')}</code>`)
  expect(rows.filter((entry) => entry.includes('Reprendre la purge'))).toHaveLength(2)
  const confirmations = rows.flatMap(sheets)
  expect(confirmations).toHaveLength(2)
  for (const { form, contents } of confirmations)
    expect(contents).toContain(`Adresse du document : ${formValue(form, 'slug')}. La purge est irréversible`)
})

it.each(['en', 'fr'] as const)(
  'negotiates %s on every browser flow and serves configured branding',
  async (locale) => {
    const french = locale === 'fr'
    const baseSend = runtime({
      LOCALE: french ? 'en' : 'fr',
      FORGE_NAME: 'Ember Studio',
      BRAND: '{"accent":"#123a6f","landingText":"Ember landing","label":"  Ember & Co  "}',
      ALLOW_DCR: 'true',
      AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoin: false }]),
    })
    const send: Handle = (path, init) => {
      const headers = new Headers(init?.headers)
      headers.set('Accept-Language', locale)
      return baseSend(path, { ...init, headers })
    }
    const idp = mockProvider()
    const owner = await idp.signedIn(send, admin)
    const pending = await idp.signedIn(send, 'awaiting-approval')
    const anonymous = new Browser(send)
    const emptyCatalogue = await html(owner, '/artefacts')
    expect(emptyCatalogue).toContain(
      `<a href="/connect">${french ? 'Connecter un agent' : 'Connect an agent'}</a>`,
    )
    const token = await issueToken(owner, 'Locale test')
    await publish(send, token, slug, 'Quarterly report')
    const pages = [
      [anonymous, '/login', 'Sign in', 'Se connecter'],
      [pending, '/', 'Pending access', 'Accès en attente'],
      [owner, '/artefacts', 'Search title, slug or tag', 'Rechercher par titre, identifiant ou tag'],
      [owner, room, 'Advanced settings', 'Réglages avancés'],
      [owner, deleted, 'Deleted documents', 'Documents supprimés'],
      [owner, tokens, 'Create a token', 'Créer un jeton'],
      [owner, redirects, 'Source prefix', 'Préfixe source'],
      [owner, members, 'Invitation links', 'Liens d’invitation'],
      [owner, bots, 'Create a robot', 'Créer un robot'],
      [owner, '/connect', 'MCP endpoint', 'Point d’accès MCP'],
    ] as const
    for (const [browser, path, en, fr] of pages) {
      const response = await browser.request(path)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Language')).toBe(locale)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      const document = await response.text()
      expect(document, path).toContain(french ? fr : en)
      expect(document, path).toContain(`lang="${locale}"`)
      expect(document, path).toContain('Ember Studio')
      // The document room is a reading room: it has no shell footer.
      if (path !== room) expect(document, path).toContain('Ember &amp; Co</a>')
    }
    const home = await owner.request('/')
    expect(home.status).toBe(303)
    expect(home.headers.get('Location')).toBe('/artefacts')
    const held = await pending.request('/artefacts?view=list')
    expect(held.status).toBe(303)
    expect(held.headers.get('Location')).toBe('/')
    const catalogue = await html(owner, '/artefacts')
    expect(catalogue).toContain('class="forge-shell"')
    expect(catalogue).toContain('class="forge-nav__link" href="/artefacts" aria-current="page"')
    expect(catalogue.match(/class="forge-nav__link"[^>]*aria-current="page"/g)).toHaveLength(2)
    expect(catalogue).toMatch(
      /<details class="forge-drawer"><summary class="forge-menu forge-button">Menu<\/summary>.*?href="\/artefacts" aria-current="page".*?action="\/logout".*?<\/details><\/div><div class="forge-tray__sections">.*?href="\/artefacts" aria-current="page".*?action="\/logout"/s,
    )
    expect(catalogue).toContain('data-catalogue-feed="list"')
    expect(catalogue).toContain('<table')
    expect(catalogue).toContain(`href="/view/${slug}?panel=share"`)
    expect(catalogue).toContain('Quarterly report')
    expect(catalogue).not.toContain(`/_forge/preview/${slug}`)
    expect(catalogue).not.toContain('<dl>')
    expect(catalogue).toMatch(/<td[^>]*><time datetime="[^"]+Z" title="[^"]+ UTC">[^<]+<\/time>/)
    expect(catalogue).toContain(`>${french ? 'Interne' : 'Internal'}</span>`)
    expect(catalogue).toContain(french ? 'Tous les documents</a>' : 'All documents</a>')
    expect(catalogue).toContain(french ? 'Dernière mise à jour' : 'Recently updated')
    expect(catalogue).toContain(french ? 'Résultats affichés :' : 'Results shown:')
    expect(catalogue).toContain(
      `<a class="forge-catalogue-title" href="/view/${slug}"><span>Quarterly report</span></a>`,
    )
    const details = french ? 'Détails' : 'Details'
    expect(catalogue).toContain(
      `<a href="/view/${slug}?panel=details" aria-label="${details} — Quarterly report">${details}</a>`,
    )
    const invalidInvite = await html(anonymous, '/invite/invalid', 404)
    expect(invalidInvite).toContain('forge-panel--invite')
    expect(invalidInvite).toContain('Ember &amp; Co</a>')
    const connection = await owner.request('/connect')
    expect(connection.status).toBe(200)
    const connect = await connection.text()
    expect(connect).toContain(
      french ? 'Point d’accès MCP (Streamable HTTP) :' : 'MCP endpoint (Streamable HTTP):',
    )
    const copyControl =
      /<button[^>]*type="button" data-copy="" data-copied="[^"]+" data-failed="[^"]+" hidden="">(?:Copy|Copier)<\/button>/
    expect(connect).toMatch(
      new RegExp(`<div class="forge-copy"><code>${manage}/mcp</code>${copyControl.source}</div>`),
    )
    const block = new RegExp(
      `<div class="forge-copy forge-copy--block"><pre><code>[\\s\\S]+?</code></pre>${copyControl.source}</div>`,
      'g',
    )
    const publication = /<section id="first-publish"[^>]*>(.*?)<\/section>/s.exec(connect)?.[1]
    expect(publication).toMatch(block)
    expect(publication).toContain(french ? 'tous les membres internes' : 'all internal members')
    expect(publication).toContain(french ? 'Attends ma confirmation' : 'Wait for my confirmation')
    expect(publication).toContain('expectedRevision: 0')
    expect(publication).toContain('href="/artefacts?q=hello"')
    const script = /<script>([^<]+)<\/script>/.exec(connect)?.[1]
    if (!script) throw new Error('Expected the copy script on the connection page')
    const hash = createHash('sha256').update(script).digest('base64')
    const policy = connection.headers.get('Content-Security-Policy')?.split('; ')
    expect(policy?.find((rule) => rule.startsWith('script-src '))?.split(' ')).toContain(`'sha256-${hash}'`)
    const panels = Array.from(
      connect.matchAll(
        /<details class="forge-connect-client" name="forge-client"( open="")?><summary>([^<]+) <small>([^<]+)<\/small><\/summary><ol class="forge-steps">([\s\S]*?)<\/ol><\/details>/g,
      ),
    )
    expect(panels.map(([, , client]) => client)).toEqual([
      'claude.ai',
      'Claude Desktop',
      'Claude Code',
      'Codex',
      'OMP',
      'Hermes',
    ])
    expect(panels.filter(([, open]) => open).map(([, , client]) => client)).toEqual(['Claude Code'])
    for (const [, , , , steps] of panels.slice(2)) expect(steps).toMatch(block)
    expect(
      panels.map(([, , , , steps]) => steps.replace(/<ul>[\s\S]*?<\/ul>/g, '').match(/<li>/g)?.length),
    ).toEqual([2, 1, 2, 1, 3, 3])
    expect(panels.map(([, , , kind]) => kind)).toEqual([
      french ? 'Application web' : 'Web app',
      french ? 'Application de bureau' : 'Desktop app',
      'Terminal',
      'Terminal',
      'Terminal',
      'Robot',
    ])
    const claudeAiSteps = /^<li><ul><li>([^<]+)<\/li><li>([^<]+)<\/li><\/ul><\/li><li>([^<]+)<\/li>$/.exec(
      panels[0][4],
    )
    expect(claudeAiSteps?.[1]).toMatch(french ? /^Compte individuel :/ : /^Individual accounts:/)
    expect(claudeAiSteps?.[2]).toMatch(french ? /^Team et Enterprise :/ : /^Team and Enterprise:/)
    expect(claudeAiSteps?.[3]).toMatch(
      french ? /^Saisissez un nom et l’URL MCP.*CIMD/ : /^Enter a name and the MCP URL.*CIMD/,
    )
    expect(panels[1][4]).toContain('JSON')
    expect(panels[2][4]).toContain(
      `<pre><code>claude mcp add --transport http forge ${manage}/mcp</code></pre>`,
    )
    expect(panels[2][4]).toMatch(/<\/li><li>[^<]*\/mcp[^<]*<\/li>$/)
    expect(panels[3][4]).toContain(
      `<pre><code>codex mcp add forge --url ${manage}/mcp\ncodex mcp login forge</code></pre>`,
    )
    expect(panels[4][4]).toContain('/mcp reload,')
    expect(panels[4][4]).toContain('/mcp reauth forge.')
    expect(panels[4][4]).toContain(
      `<pre><code>${JSON.stringify(
        {
          mcpServers: {
            forge: {
              type: 'http',
              url: `${manage}/mcp`,
              oauth: {
                clientId: `${manage}/oauth/clients/local.json`,
                redirectUri: 'http://127.0.0.1:3000/callback',
              },
            },
          },
        },
        null,
        2,
      ).replaceAll('"', '&quot;')}</code></pre>`,
    )
    expect(panels[5][4]).toContain('<pre><code>FORGE_API_TOKEN=…</code></pre>')
    expect(panels[5][4]).toContain(
      `<pre><code>mcp_servers:\n  forge:\n    url: &quot;${manage}/mcp&quot;\n    headers:\n      Authorization: &quot;Bearer \${FORGE_API_TOKEN}&quot;</code></pre>`,
    )
    expect(connect).toContain(
      french ? 'Utilisez cette adresse pour tous les clients.' : 'Use this address for every client.',
    )
    expect(connect).toContain(
      `<div class="forge-notice forge-notice--info" role="status"><span class="forge-sr-only">Information: </span><strong>${french ? 'Vérifier la connexion' : 'Verify the connection'}</strong>`,
    )
    expect(connect).toContain(french ? 'lancez l’outil whoami' : 'run the whoami tool')
    expect(connect).toContain('src="/logo.svg"')
    const sample = await html(owner, room)
    expect(sample).toContain('href="/favicon.svg"')
    if (french)
      for (const english of [
        'Open document',
        'Files',
        'Current revision',
        'Create a share link',
        'Sign out',
        'Delete document',
        'New slug',
      ])
        expect(sample).not.toContain(english)
    const [grid, list] = french ? ['Grille', 'Liste'] : ['Grid', 'List']
    const publicSend = runtime({ LOCALE: locale, PUBLIC_INDEX: 'true' })
    const emptyIndex = await html(new Browser(publicSend), `${read}/`)
    expect(emptyIndex).toContain(
      `<p class="forge-empty">${french ? 'Aucun document publié pour le moment.' : 'Nothing has been published yet.'}</p>`,
    )
    expect(emptyIndex).toContain(`<a href="/?view=list">${list}</a>`)
    const identity = { artefactId: await artefactId(owner) }
    await post(owner, detail, {
      action: 'access',
      visibility: 'public',
      internalAccess: 'editor',
      ...identity,
    })
    const publicIndex = await html(new Browser(publicSend), `${read}/`)
    expect(publicIndex).not.toContain(french ? 'Artefacts publics' : 'Public artefacts')
    expect(publicIndex).toContain(
      `<a class="forge-button forge-button--primary" href="${manage}/artefacts">${french ? 'Se connecter' : 'Sign in'}</a></header>`,
    )
    expect(publicIndex).toContain('<ul class="forge-gallery" role="list" aria-label="Documents">')
    expect(publicIndex).toContain('Quarterly report')
    const publicList = await html(new Browser(publicSend), `${read}/?view=list`)
    expect(publicList).toContain(
      '<ul class="forge-gallery forge-gallery--list" role="list" aria-label="Documents">',
    )
    expect(publicList).toContain(
      `<a href="/?public=1">${grid}</a><a href="/?view=list" aria-current="page">${list}</a>`,
    )
    const css = await send('/style.css')
    expect(await css.text()).toContain('--forge-accent:#123a6f')
    for (const origin of [read, manage]) {
      const icon = await send(`${origin}/favicon.svg`)
      expect(icon.headers.get('Content-Type')).toContain('image/svg+xml')
      expect(await icon.text()).toContain('<svg')
    }
    const landing = await html(anonymous, `${read}/`)
    expect(landing).toContain('Ember landing')
    expect(landing).toContain('href="/favicon.svg"')
    expect(landing).toContain('<title>Ember Studio</title>')
    expect(landing).toContain('Ember &amp; Co</div>')
    expect(landing).toContain('<h1 class="forge-title"><span><span>Ember Studio</span></span></h1>')
    const missingUrl = `${read}/a/${slug}/missing.html`
    const notFound = await html(anonymous, missingUrl, 404)
    expect(notFound).toContain(`lang="${locale}"`)
    expect(notFound).toContain('forge-panel--error')
    expect(notFound).toContain('Ember &amp; Co</div>')
    await post(owner, detail, {
      action: 'access',
      visibility: 'private',
      internalAccess: 'editor',
      ...identity,
    })
    const unavailable = runtime({
      LOCALE: locale,
      PUBLIC_INDEX: 'true',
      DB: new Proxy(db, {
        get(target, key) {
          if (key === 'prepare')
            return () => {
              throw new Error('D1 unavailable')
            }
          return Reflect.get(target, key, target)
        },
      }),
    })
    const failed = await unavailable(`${read}/`)
    expect(failed.status).toBe(503)
    const errorPage = await failed.text()
    expect(errorPage).toContain(`lang="${locale}"`)
    expect(errorPage).toContain('forge-panel--error')
    expect(failed.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(failed.headers.get('Cache-Control')).toBe('private, no-store')
    expect(failed.headers.get('Referrer-Policy')).toBe('same-origin')
    expect(failed.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )

    const privateUrl = `${read}/a/${slug}/`
    const reader = new Browser(send)
    const start = await reader.request(privateUrl, { headers: navigation })
    expect(start.status).toBe(302)
    const handoff = await pending.request(location(start), { headers: navigation })
    expect(handoff.status).toBe(200)
    expect(handoff.headers.get('Content-Language')).toBe(locale)
    const handoffHtml = await handoff.text()
    expect(handoffHtml).toContain(french ? 'Continuer vers Forge' : 'Continue to Forge')
    expect(handoffHtml).toContain(`<html lang="${locale}">`)
    expect(handoffHtml).toContain('Ember &amp; Co</div>')
    expect(handoff.headers.get('Content-Security-Policy')).toContain("font-src 'self'")
    const handoffFields = (document: string) =>
      new URLSearchParams(
        Object.fromEntries(
          ['code', 'state', 'nonce', 'return'].map((key) => [key, formValue(document, key)]),
        ),
      )
    const fields = handoffFields(handoffHtml)
    const complete = await reader.request(`${read}/_forge/session`, {
      method: 'POST',
      headers: { origin: manage },
      body: fields,
    })
    expect(complete.status).toBe(303)
    const waiting = await html(reader, privateUrl)
    expect(waiting).toContain(french ? 'Accès en attente' : 'Pending access')
    expect(waiting).toContain('Ember &amp; Co</div>')
    expect((await reader.request(privateUrl)).headers.get('Content-Security-Policy')).toContain(
      "font-src 'self'",
    )
    const next = await new Browser(send).request(privateUrl, { headers: navigation })
    const nextHandoff = await pending.request(location(next), { headers: navigation })
    const retry = await anonymous.request(`${read}/_forge/session`, {
      method: 'POST',
      headers: { origin: manage },
      body: handoffFields(await nextHandoff.text()),
    })
    expect(retry.status).toBe(400)
    expect(retry.headers.get('Content-Language')).toBe(locale)
    const retryHtml = await retry.text()
    expect(retryHtml).toContain(french ? 'Réessayer de se connecter' : 'Try signing in again')
    expect(retryHtml).toContain('Ember &amp; Co</div>')

    const register = await send('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Locale test client',
        token_endpoint_auth_method: 'none',
        redirect_uris: ['https://client.example/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    })
    expect(register.status).toBe(201)
    const { client_id } = await register.json<{ client_id: string }>()
    const authorize = `/authorize?${new URLSearchParams({
      client_id,
      redirect_uri: 'https://client.example/callback',
      response_type: 'code',
      code_challenge: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
      code_challenge_method: 'S256',
      resource: `${manage}/mcp`,
      scope: 'mcp',
    })}`
    const consentPage = await owner.request(authorize)
    expect(consentPage.status).toBe(200)
    expect(consentPage.headers.get('Content-Language')).toBe(locale)
    const consent = await consentPage.text()
    expect(consent).toContain(`<html lang="${locale}">`)
    expect(consent).toContain(french ? 'Autoriser' : 'Allow')
    expect(consent).toContain('Locale test client')
    expect(consent).toContain('forge-panel--consent')
    expect(consent).toContain('Ember &amp; Co</a>')
    const metadata = await send('/.well-known/oauth-protected-resource/mcp')
    expect(metadata.headers.has('Content-Language')).toBe(false)
    expect(await metadata.json()).toMatchObject({ resource_name: 'Ember Studio' })
    const local = new URL(authorize, manage)
    const localClientId = `${manage}/oauth/clients/local.json`
    const fetchIdp = fetch
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      input === localClientId ? send(localClientId) : fetchIdp(input, init),
    )
    local.searchParams.set('client_id', localClientId)
    local.searchParams.set('redirect_uri', 'http://127.0.0.1:3000/callback')
    expect(await html(owner, local)).toContain(french ? 'Client MCP local' : 'Local MCP client')
    const shellPath = '/artefacts?view=list'
    const shell = await html(owner, shellPath)
    const forms = [
      ...shell.matchAll(
        /<form class="forge-language-switch" action="\/_forge\/language" method="post">(.*?)<\/form>/gs,
      ),
    ]
    expect(forms).toHaveLength(2)
    for (const [, form] of forms) {
      expect(form).toContain(`<legend>${french ? 'Langue' : 'Language'}</legend>`)
      for (const language of ['fr', 'en']) {
        expect(form).toContain(
          `class="forge-language-switch__button" type="submit" name="language" value="${language}" lang="${language}"`,
        )
        expect(form).toContain(
          `aria-label="${language === 'fr' ? 'Français' : 'English'}" aria-pressed="${language === locale}">${language.toUpperCase()}</button>`,
        )
      }
      expect(form).not.toContain('name="return"')
    }
    const other = french ? 'en' : 'fr'
    const switched = await owner.request('/_forge/language', {
      method: 'POST',
      headers: { Origin: manage, Referer: manage + shellPath },
      body: new URLSearchParams({ language: other }),
    })
    expect(switched.status).toBe(303)
    expect(switched.headers.get('Location')).toBe(shellPath)
    const switchedPage = await owner.request(location(switched))
    expect(switchedPage.headers.get('Content-Language')).toBe(other)
    const switchedBody = await switchedPage.text()
    expect(switchedBody).toContain(`<html lang="${other}">`)
    expect(switchedBody).toContain(
      french ? 'Search title, slug or tag' : 'Rechercher par titre, identifiant ou tag',
    )
  },
)

it('fails closed on invalid locale or unsafe brand data', async () => {
  expect((await runtime({ LOCALE: 'de' })('/login')).status).toBe(503)
  expect(
    (await runtime({ BRAND: '{"accent":"red; background: url(https://example.test)"}' })('/login')).status,
  ).toBe(503)
})

it('uses UTC by default and a configured named zone for absolute timestamps without changing recent labels', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  await publish(send, await issueToken(owner, 'Date formatting'), slug, 'Date fixture')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  try {
    const match = /<time datetime="([^"]+)" title="([^"]+)">([^<]+)<\/time>/
    const utc = match.exec(await html(owner, '/artefacts'))
    const local = await runtime({ TIMEZONE: 'America/New_York' })('/artefacts', {
      headers: { Cookie: owner.cookieHeader() },
    })
    expect(local.status).toBe(200)
    const eastern = match.exec(await local.text())
    expect(utc?.[2]).toMatch(/ UTC$/)
    expect(eastern?.[2]).toMatch(/ (?:GMT-|\b[EC][SD]T)/)
    expect(eastern?.[2]).not.toBe(utc?.[2])
    expect(utc?.[3]).toBe('now')
    expect([eastern?.[1], eastern?.[3]]).toEqual([utc?.[1], utc?.[3]])
  } finally {
    clock.mockRestore()
  }
  expect((await runtime({ TIMEZONE: 'Europe/Missing' })('/login')).status).toBe(503)
  expect((await runtime({ TIMEZONE: '+02:00' })('/login')).status).toBe(503)
})

it('renders short elapsed and future times and falls back to a short absolute date beyond eight weeks', () => {
  const now = Date.UTC(2026, 1, 26)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const zone = { locale: 'en', timeZone: 'UTC' } as const
  const minute = 60_000
  const day = 24 * 60 * minute
  try {
    for (const [offset, label] of [
      [-minute + 1, /^now$/],
      [-minute, /^1 min\.? ago$/],
      [-60 * minute, /^1 hr\.? ago$/],
      [-day, /^1 day ago$/],
      [day, /^in 1 day$/],
      [-6 * day, /^6 days? ago$/],
      [-7 * day, /^1 wk\.? ago$/],
      [-56 * day, /^8 wk\.? ago$/],
      [-56 * day - 1, /^31\/12\/2025$/],
      [3 * day, /^in 3 days$/],
    ] as const) {
      const rendered = String(time(zone, now + offset))
      expect(rendered).toContain(`datetime="${new Date(now + offset).toISOString()}"`)
      expect(/>([^<]+)<\/time>/.exec(rendered)?.[1]).toMatch(label)
    }
    expect(time(zone, null)).toBe('—')
  } finally {
    clock.mockRestore()
  }
})

it.each([
  ['UTC', '2026-11-21T23:00:00Z', '2026-11-23T00:30:00Z'],
  // Both instants are on November 1 locally, 24.5 hours apart across the fallback.
  ['America/New_York', '2026-11-01T04:05:00Z', '2026-11-02T04:35:00Z'],
])('describes elapsed days without a calendar-day label in %s', (timeZone, timestamp, now) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now))
  try {
    expect(String(time({ locale: 'en', timeZone }, Date.parse(timestamp)))).toMatch(/>1 day ago<\/time>$/)
  } finally {
    clock.mockRestore()
  }
})
