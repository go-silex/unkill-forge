import { describe, expect, it } from 'vitest'
import { resetAccess } from '../src/core/access-reset'
import { createOwnToken } from '../src/core/own-tokens'
import { db, delegated, localMember } from './actor-projection-helpers'
import {
  admit,
  application,
  audits,
  confirm,
  contextualAuthority,
  environment,
  instance,
  mcp,
  putUpload,
  racing,
  runtime,
  setupDelegatedOperations,
  sha256,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { type Browser, manage, setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
setupDelegatedOperations()

const path = '/admin/access-reset'
const admin = { administration: { global: true, scopes: [] } }
const send = standalone({ ALLOW_DCR: 'true' })
const cookies = (browser: Browser) => ({ cookie: browser.cookieHeader() })
const show = (subject: string) => `${path}?${new URLSearchParams({ subject })}`
const post = (session: { cookie: string }, fields: Record<string, string>, target = runtime, to = path) =>
  visit(
    session,
    to,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
      body: new URLSearchParams(fields).toString(),
    },
    target,
  )
const reset = (memberId: string, subject: string) => ({ action: 'reset', memberId, subject })
// The application's current word on each person, so that the administrator and the target can differ.
const answers = (people: Record<string, object>) => {
  application.answer = (call) => confirm(people[call.body.actor.subject] ?? {})(call)
}
const uses = async (bearer: string) => (await mcp(bearer, 'list_short_links')).status
const opens = async (browser: Browser) => (await visit(cookies(browser), '/connections')).status
const holder = async (subject: string) => {
  const id = await db
    .prepare("SELECT member_id FROM identities WHERE provider = 'team' AND subject = ?")
    .bind(subject)
    .first<string>('member_id')
  if (!id) throw new Error('Expected a known person')
  return id
}
const revocations = async () =>
  (
    await db
      .prepare(`SELECT a.at, m.delegated_subject AS actor, a.detail_json AS detail
        FROM audit_log a LEFT JOIN members m ON m.id = a.member_id WHERE a.action = 'identity.revoke'`)
      .all<{ at: number; actor: string; detail: string }>()
  ).results
// Everything a reset may write, and what it never may, without the lookup entries.
const state = async () =>
  JSON.stringify(
    (
      await db.batch(
        [
          'SELECT * FROM members ORDER BY id',
          'SELECT id_hash, revoked_at, generation FROM sessions ORDER BY id_hash',
          'SELECT id, revoked_at FROM api_tokens ORDER BY id',
          "SELECT id FROM audit_log WHERE action <> 'authority.lookup' ORDER BY id",
        ].map((sql) => db.prepare(sql)),
      )
    ).map(({ results }) => results),
  )

// Two sessions, a connection from each and an API token, all proved to work.
async function equipped(subject: string) {
  const idp = mockProvider()
  const browsers = [await idp.signedIn(send, subject), await idp.signedIn(send, subject)]
  const flows = [await authorize(send, browsers[0], false), await authorize(send, browsers[1], false)]
  const held = [await tokens(await flows[0].exchange()), await tokens(await flows[1].exchange())]
  const issued = await post(cookies(browsers[0]), { action: 'create', name: 'Assistant' }, runtime, '/tokens')
  const apiToken = (await issued.text()).match(/fgt_[A-Za-z0-9_-]{43}/)?.[0]
  if (!apiToken) throw new Error('Expected the new token')
  const statuses = async () => [
    ...(await Promise.all(browsers.map(opens))),
    ...(await Promise.all([apiToken, ...held.map(({ access_token }) => access_token)].map(uses))),
  ]
  expect(await statuses()).toEqual([200, 200, 200, 200, 200])
  return { browsers, flows, held, statuses, memberId: await holder(subject) }
}

describe('delegated access reset', () => {
  it('ends every credential of an inactive person for good, and nothing of anyone else', async () => {
    const target = await equipped('user-target')
    const bystander = await equipped('user-bystander')
    const unfinished = await authorize(send, target.browsers[0], false)
    const chief = await signedIn('chief', 'user-chief')
    const { status, role, affiliation } =
      (await db
        .prepare('SELECT status, role, affiliation FROM members WHERE id = ?')
        .bind(target.memberId)
        .first<Record<string, string>>()) ?? {}
    answers({ 'user-chief': admin, 'user-target': { status: 'inactive' } })

    const html = await (await visit(chief, show('user-target'))).text()
    for (const shown of ['user-target', instance, 'Test team', 'This is not a ban', target.memberId])
      expect(html).toContain(shown)
    const before = Date.now()
    const done = await post(chief, reset(target.memberId, 'user-target'))
    expect(done.status).toBe(200)
    expect(await done.text()).toContain('All existing access has ended for user-target.')

    // The application admits the person again: what they held stays unusable.
    answers({ 'user-chief': admin })
    const ended = await target.statuses()
    expect(ended.slice(0, 2)).not.toContain(200)
    expect(ended.slice(2)).toEqual([401, 401, 401])
    for (const [index, flow] of target.flows.entries())
      expect((await flow.refresh(target.held[index].refresh_token)).status).toBe(400)
    const late = await unfinished.exchange()
    if (late.status === 200) expect(await uses((await tokens(late)).access_token)).toBe(401)
    expect(await bystander.statuses()).toEqual([200, 200, 200, 200, 200])
    expect((await bystander.flows[0].refresh(bystander.held[0].refresh_token)).status).toBe(200)
    expect(
      await db
        .prepare('SELECT status, role, affiliation FROM members WHERE id = ?')
        .bind(target.memberId)
        .first(),
    ).toEqual({ status, role, affiliation })

    // A new sign-in and a new authorization work.
    await equipped('user-target')

    const [entry, ...others] = await revocations()
    expect(others).toEqual([])
    expect(entry.actor).toBe('user-chief')
    expect(entry.at).toBeGreaterThanOrEqual(before)
    const lookup = (await audits()).find(({ detail }) => detail.operation === 'manage.access_reset_action')
    expect(lookup?.detail).toMatchObject({ outcome: 'allowed', subject: { subject: 'user-chief' } })
    expect(JSON.parse(entry.detail)).toEqual({
      id: target.memberId,
      provider: 'team',
      subject: 'user-target',
      by: 'administrator',
      operation_id: lookup?.detail.operation_id,
    })
  }, 30_000)

  it('refuses a sign-in that began before the reset, and admits one that began after', async () => {
    const idp = mockProvider()
    const first = await idp.signedIn(send, 'user-target')
    const { begin, issue } = idp
    const pending = await begin(first)
    const callback = await issue(pending, 'user-target')
    answers({ 'user-chief': admin })
    const chief = await signedIn('chief', 'user-chief')
    expect((await post(chief, reset(await holder('user-target'), 'user-target'))).status).toBe(200)
    await first.request(callback)
    expect(await opens(first)).not.toBe(200)
    expect(await opens(await idp.signedIn(send, 'user-target'))).toBe(200)
  })

  it('ends the uploads the person prepared, and nobody else’s', async () => {
    const body = 'hello'
    const file = { size: body.length, sha256: await sha256(body) }
    const prepare = async (subject: string) => {
      const bearer = await token(subject)
      const files = ['sent.html', 'late.html'].map((name) => ({ path: name, ...file }))
      const prepared = await toolResult(await mcp(bearer, 'create_uploads', { slug: subject, files }))
      const [sent, late] = prepared.value.files as { url: string; uploadId: string }[]
      expect(await putUpload(sent.url, body)).toBe(204)
      return { sent, late }
    }
    const publish = async (subject: string, uploadId: string) => {
      const files = [{ path: 'sent.html', uploadId }]
      const change = { slug: subject, title: 'Draft', mode: 'replace', expectedRevision: 0, files }
      return (await toolResult(await mcp(await fresh(subject), 'publish', change))).isError
    }
    // A credential issued after the reset, so that only the upload itself can be refused.
    const fresh = async (subject: string) => {
      const id = await holder(subject)
      const generation = await db
        .prepare('SELECT generation FROM members WHERE id = ?')
        .bind(id)
        .first<number>('generation')
      const bearer = await createOwnToken(db, { id, generation: generation ?? -1 }, 'New', Date.now(), true)
      if (!bearer) throw new Error('Expected a token')
      return bearer
    }
    const target = await prepare('user-target')
    const other = await prepare('user-other')
    const chief = await signedIn('chief', 'user-chief')
    answers({ 'user-chief': admin })
    expect((await post(chief, reset(await holder('user-target'), 'user-target'))).status).toBe(200)
    expect(await putUpload(target.late.url, body)).toBe(404)
    expect(await publish('user-target', target.sent.uploadId)).toBe(true)
    expect(await putUpload(other.late.url, body)).toBe(204)
    expect(await publish('user-other', other.sent.uploadId)).toBe(false)
  })

  it('reports a committed reset without asking the application again', async () => {
    const chief = await signedIn('chief', 'user-chief')
    await signedIn('target', 'user-target')
    let asked = 0
    application.answer = (call) => (++asked === 1 ? confirm(admin)(call) : 'fail')
    const response = await post(chief, reset('target', 'user-target'))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('All existing access has ended for user-target.')
    expect(await revocations()).toHaveLength(1)
  })

  it('never shows two subjects the same way on the page, in the confirmation or in the result', async () => {
    const chief = await signedIn('chief', 'user-chief')
    const subjects = [
      'team 17',
      'team[U+0020]17',
      'team%{20}17',
      'team%{25}{20}17',
      'team  17',
      'team 17 ',
      'team\u200b17',
      'team\u00a017',
      'te\u0430m17',
      'team17',
    ]
    for (const [index, subject] of subjects.entries()) await signedIn(`person-${index}`, subject)
    answers({ 'user-chief': admin })
    const shown: string[] = []
    for (const [index, subject] of subjects.entries()) {
      const html = await (await visit(chief, show(subject))).text()
      const notation = html.match(/<code>([^<]*)<\/code>/)?.[1] ?? ''
      shown.push(notation)
      expect(html.match(/Identifier: ([^<]*)\. All their/)?.[1]).toBe(notation)
      const done = await post(chief, reset(`person-${index}`, subject))
      expect((await done.text()).match(/access has ended for ([^<]*)\.</)?.[1]).toBe(notation)
      const targets = (await revocations()).map(({ detail }) => JSON.parse(detail).subject)
      expect(targets.toSorted()).toEqual(subjects.slice(0, index + 1).toSorted())
    }
    expect(shown.slice(0, 3)).toEqual(['team%{20}17', 'team[U+0020]17', 'team%{25}{20}17'])
    // A reader cannot tell these apart by spacing, invisible characters or a lookalike letter.
    expect(shown.every((notation) => /^[!-~]+$/.test(notation))).toBe(true)
    expect(new Set(shown).size).toBe(subjects.length)
  })

  it('changes nothing without current global administration', async () => {
    await signedIn('target', 'user-target')
    const chief = await signedIn('chief', 'user-chief')
    await db.prepare("UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal'").run()
    answers({ 'user-chief': admin })
    expect((await visit(chief, show('user-target'))).status).toBe(200)
    // The page was served; the right is gone before the confirmation.
    const before = await state()
    for (const [facts, status] of [
      [{}, 403],
      [{ administration: { global: false, scopes: ['grp-7'] } }, 403],
      [{ ...admin, status: 'inactive' }, 403],
      ['fail', 503],
    ] as const) {
      application.answer = facts === 'fail' ? () => 'fail' : confirm(facts)
      expect((await post(chief, reset('target', 'user-target'))).status).toBe(status)
      expect((await visit(chief, show('user-target'))).status).toBe(status)
    }
    // The administrator's own session ends while the application answers.
    answers({ 'user-chief': admin })
    application.during = () =>
      db.prepare("UPDATE sessions SET revoked_at = 1 WHERE member_id = 'chief'").run()
    expect((await post(chief, reset('target', 'user-target'))).status).not.toBe(200)
    application.during = undefined
    await db.prepare("UPDATE sessions SET revoked_at = NULL WHERE member_id = 'chief'").run()
    expect(await state()).toBe(before)
  })

  it('refuses an agent of a global administrator in core', async () => {
    await signedIn('target', 'user-target')
    const actor = await delegated('user-chief', admin)
    const agent = { ...actor, delegated: { ...actor.delegated, human: false } }
    const before = await state()
    const target = { memberId: 'target', subject: 'user-target' }
    await expect(resetAccess(runtime, { actor: agent, groups: null }, target)).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(await state()).toBe(before)
  })

  it('selects nobody by name, email, other source, robot or mismatched record', async () => {
    const chief = await signedIn('chief', 'user-chief')
    await signedIn('target', 'user-target')
    await signedIn('neighbour', 'user-neighbour')
    await signedIn('machine', 'user-machine')
    await localMember('foreign')
    await db.batch([
      db.prepare("UPDATE members SET name = 'Sam Rivera' WHERE id IN ('target', 'neighbour')"),
      db.prepare("UPDATE identities SET email = 'sam@forge.example' WHERE member_id = 'target'"),
      db.prepare("UPDATE members SET kind = 'bot', affiliation = 'internal' WHERE id = 'machine'"),
      db.prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
        VALUES ('former', 'user-foreign', 'foreign', 1, 0)`),
    ])
    answers({ 'user-chief': admin })
    const before = await state()
    const unknown = 'Nobody has signed in to this installation with exactly this identifier'
    for (const value of [
      'Sam Rivera',
      'sam@forge.example',
      'USER-TARGET',
      'user-target ',
      'user-foreign',
      'user-machine',
      'nobody',
    ]) {
      const html = await (await visit(chief, show(value))).text()
      expect(html, value).toContain(unknown)
      expect(html, value).not.toContain('value="reset"')
    }
    for (const [memberId, subject] of [
      ['target', 'user-neighbour'],
      ['foreign', 'user-foreign'],
      ['machine', 'user-machine'],
      ['target', 'sam@forge.example'],
      ['nobody', 'nobody'],
    ]) {
      const refused = await post(chief, reset(memberId, subject))
      expect(refused.status, subject).toBe(404)
      expect(await refused.text(), subject).toContain('The requested item was not found.')
    }
    expect((await post(chief, { action: 'reset', subject: 'user-target' })).status).toBe(400)
    expect(await state()).toBe(before)

    // The subject is bound to another person between the form and the write.
    const moved = racing(() =>
      db.batch([
        db.prepare("DELETE FROM sessions WHERE member_id IN ('target', 'neighbour')"),
        db.prepare("DELETE FROM identities WHERE member_id = 'target'"),
        db.prepare("UPDATE identities SET subject = 'user-target' WHERE member_id = 'neighbour'"),
      ]),
    )
    await post(chief, reset('target', 'user-target'), moved)
    expect(await revocations()).toEqual([])
  })

  it('leaves no partial effect, audit entry or success when the last write fails', async () => {
    const chief = await signedIn('chief', 'user-chief')
    await signedIn('target', 'user-target')
    await db
      .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
        VALUES ('key', 'target', 'Key', 'fgt_', 'hash', 1)`)
      .run()
    answers({ 'user-chief': admin })
    const before = await state()
    await db
      .prepare(`CREATE TRIGGER refuse_token BEFORE UPDATE OF revoked_at ON api_tokens
        BEGIN SELECT RAISE(ABORT, 'refused'); END`)
      .run()
    const outcome = await post(chief, reset('target', 'user-target')).then(
      ({ status }) => status,
      () => 500,
    )
    await db.prepare('DROP TRIGGER refuse_token').run()
    expect(outcome).toBeGreaterThanOrEqual(500)
    expect(await state()).toBe(before)
    expect((await audits()).at(-1)?.detail.outcome).toBe('failed')
    expect((await post(chief, reset('target', 'user-target'))).status).toBe(200)
    expect(await revocations()).toHaveLength(1)
  })

  it('tells an administrator who resets their own access that this session ended', async () => {
    const chief = await signedIn('chief', 'user-chief')
    answers({ 'user-chief': admin })
    expect(await (await visit(chief, show('user-chief'))).text()).toContain('This is you.')
    const response = await post(chief, reset('chief', 'user-chief'))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('including this session')
    expect((await visit(chief, path)).status).not.toBe(200)
    expect((await revocations())[0].actor).toBe('user-chief')
  })

  it('works under a contextual contract, and does not exist in standalone', async () => {
    const chief = await signedIn('chief', 'user-chief')
    await signedIn('target', 'user-target')
    const contextual = admit({ ...environment, AUTHORITY: contextualAuthority(instance) })
    application.answer = ({ body }) => ({
      status: 200,
      body: {
        ...body,
        facts: { status: 'active', affiliation: 'internal', ...admin, groups: [], contexts: [] },
      },
    })
    expect(await (await visit(chief, show('user-target'), {}, contextual)).text()).toContain('value="reset"')
    expect((await post(chief, reset('target', 'user-target'), contextual)).status).toBe(200)
    expect((await revocations())[0].actor).toBe('user-chief')

    const owner = await mockProvider().signedIn(send, 'someone')
    await db
      .prepare(
        "UPDATE members SET role = 'admin', status = 'active', affiliation = 'internal' WHERE kind = 'human'",
      )
      .run()
    expect((await owner.request(path)).status).toBe(404)
    expect(await (await owner.request('/admin/deleted')).text()).not.toContain(path)
  })
})
