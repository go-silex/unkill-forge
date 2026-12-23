import { isDeepStrictEqual } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { db } from './actor-projection-helpers'
import { consent, state } from './conformance-fixture'
import { contextualDocument } from './contextual-documents'
import { instance, scenarios } from './contextual-operation-harness'
import {
  type Answer,
  asStored,
  type Channel,
  documents,
  type Example,
  offered,
  replaying,
} from './contextual-replay'
import { admit, audits, environment, mcp, toolResult } from './delegated-operation-harness'
import { navigation, setupStorage, runtime as start } from './http'
import { mockProvider, setupOidc } from './oidc'

// The adopted examples of contract version 2 (contextual-authority-v2 §11), each played as its real client
// on a new installation that starts from its environment. docs/contextual-conformance.md reads the result.
setupStorage()
setupOidc()
afterEach(() => vi.restoreAllMocks())

const examples = scenarios as unknown as Example[]
const named = (id: string) => {
  const found = examples.find((example) => example.id === id)
  if (!found) throw new Error(`Unknown example ${id}`)
  return found
}
// No surface offers a filter by context, so this example is not played, and does not count as passed.
const unoffered = ['CTX-A22']
const standalone = ['CTX-A20']

const noAccess = 'This identity has no access'
// What an allowed operation may write: the audience and owner of a document, unless it does more.
const audience = ['artefacts', 'artefact_grants', 'share_links', 'short_links', 'audit_log']
const revision = ['artefacts', 'revisions', 'files', 'audit_log']
const effects: Record<string, string[]> = {
  'artefact.create': [...revision, 'artefact_grants', 'objects'],
  'artefact.restore_revision': revision,
  'comment.create': ['comments', 'audit_log'],
}

// What a refusal says to each client. A page says "not found" wherever a right to read is missing.
const refusals: Record<string, { status?: number; page?: RegExp; error?: string; message?: string }> = {
  not_found: { status: 404, error: 'not_found' },
  rank_insufficient: { status: 404, error: 'forbidden' },
  inactive: { status: 403, error: 'forbidden', message: noAccess },
  identity_mismatch: { status: 403, error: 'forbidden', message: noAccess },
  ceiling_violation: { status: 403, error: 'forbidden', message: noAccess },
  ceiling_route: { error: 'forbidden' },
  power_missing: { status: 403, page: /You don’t have the power this new access needs/, error: 'forbidden' },
  unbound_context: { status: 403, page: /This document has no context/, error: 'forbidden' },
  target_not_eligible: { status: 400, page: /A group you chose cannot be added/, error: 'invalid_input' },
  audience_changed: { status: 409, error: 'conflict' },
  owner_changed: { status: 303, page: /owner/ },
  context_not_allowed: { error: 'forbidden' },
  no_creation_context: { error: 'forbidden' },
  context_required: { error: 'invalid_input' },
  context_change_refused: { error: 'invalid_input' },
  context_not_single: { error: 'invalid_input' },
}
// These say no reason: the client learns no more than the refusal.
const silent = ['not_found', 'rank_insufficient', 'inactive', 'identity_mismatch', 'ceiling_violation']

const bySlug = (one: { id: string }, other: { id: string }) => (one.id < other.id ? -1 : 1)
const plain = (html: string) =>
  Array.from(html.matchAll(/>([^<]+)/g), ([, piece]) => piece.trim())
    .filter(Boolean)
    .join(' ')
const summary = (answer: Answer, page: string) =>
  answer.channel === 'browser'
    ? { status: answer.status, ...(page && { notice: page.match(/forge-notice[^>]*>([^<]*)/)?.[1] }) }
    : answer.isError
      ? answer.value
      : { done: true, access: answer.value.access }

const pageStatus = (reason: string, operation: string) => {
  if (operation === 'comment.create' && reason === 'rank_insufficient') return 403
  if (operation === 'artefact.read') return 404
  return refusals[reason].status
}

function expectRefused(outcome: string, reason: string, operation: string, answer: Answer, page: string) {
  if (outcome === 'unavailable') {
    if (answer.channel === 'browser') expect([answer.status, answer.retry]).toEqual([503, true])
    else expect(answer).toMatchObject({ isError: true, value: { error: 'unavailable', retryable: true } })
    return
  }
  const refusal = refusals[reason]
  if (answer.channel !== 'browser') {
    const { error, message } = refusal
    expect(answer).toMatchObject({ isError: true, value: { error, ...(message && { message }) } })
    if (!silent.includes(reason)) expect(answer.value.reason).toBe(reason)
    return
  }
  if (operation === 'artefact.transfer' && answer.status === 303) {
    expect(plain(page)).toMatch(ownership[reason])
    return
  }
  expect(answer.status).toBe(pageStatus(reason, operation))
  if (refusal.page) expect(plain(answer.page)).toMatch(refusal.page)
}
const ownership: Record<string, RegExp> = {
  target_not_eligible: /This person cannot receive the artefact/,
  owner_changed: /conflicts with the current state/,
}

// The exact documents or groups that a page or tool lists, the groups it lets the person add and its cursor.
function shown(operation: string, answer: Answer) {
  if (operation !== 'catalogue.page' && operation !== 'audience.search_groups') return
  if (answer.channel !== 'browser') {
    const { artefacts, groups, nextCursor } = answer.value as {
      artefacts?: { slug: string; access: string }[]
      groups?: { reference: string; addable: boolean }[]
      nextCursor?: string
    }
    if (artefacts)
      return {
        rows: artefacts.map(({ slug }) => slug).sort(),
        ranks: artefacts.map(({ slug, access }) => [slug, access]),
      }
    const choices = groups?.filter(({ addable }) => addable).map(({ reference }) => reference)
    return { rows: groups?.map(({ reference }) => reference).sort(), choices, cursor: nextCursor }
  }
  const { page } = answer
  const found = (pattern: RegExp) => Array.from(page.matchAll(pattern), ([, value]) => value)
  if (operation === 'catalogue.page') {
    // One entry per row of the table, a repeated one included.
    const [, ...rows] = page.split('<tr data-artefact-id=')
    return {
      rows: rows.map((row) => /forge-catalogue-title" href="\/view\/([^"/?#]+)/.exec(row)?.[1]).sort(),
    }
  }
  const body = page.split('<tbody>')[1]?.split('</tbody>')[0] ?? ''
  return {
    rows: body
      .split('<tr>')
      .slice(1)
      .map((row) => /grp-[\w-]+/.exec(plain(row))?.[0])
      .sort(),
    choices: found(/name="add" value="&quot;([^&]+)&quot;"/g),
    cursor: found(/[?&;]cursor=([\w-]+)/g)[0],
  }
}

function expectAllowed({ id, expected, engine }: Example, answer: Answer) {
  const { name, input } = engine.operation
  const listed = shown(name, answer)
  if (name === 'catalogue.page')
    expect(listed?.rows).toEqual(expected.rows?.map(({ artefact }) => artefact).sort())
  if (name === 'audience.search_groups')
    expect(listed).toEqual({
      rows: [...(expected.choices ?? []), ...(expected.unavailable_choices ?? [])].sort(),
      choices: expected.choices,
      cursor: expected.next_cursor,
    })
  if (answer.channel === 'browser') {
    expect(answer.status).toBe(/set_audience|restore|transfer$|create_share/.test(name) ? 303 : 200)
    for (const { artefact, owner_state } of expected.rows ?? [])
      if (!owner_state) expect(answer.page, id).toContain(`/artefacts/${artefact}`)
    const lines = answer.page.split('<tr>')
    for (const { artefact, owner_state } of expected.rows ?? []) {
      if (!owner_state) continue
      const line = lines.find((row) => row.includes(artefact))
      expect(line).toContain(owner_state === 'needs_recovery' ? 'Needs a new owner' : 'Can own it')
    }
    return
  }
  expect(answer.isError).toBe(false)
  const { value } = answer
  if (name === 'artefact.read') expect(value.access).toBe(expected.rank)
  if (expected.context) expect(value.context).toBe(expected.context)
  if (expected.rows) {
    const rows = (value.artefacts as { slug: string; access: string }[]).map(({ slug, access }) => [
      slug,
      access,
    ])
    expect(new Map(rows as [string, string][])).toEqual(
      new Map(expected.rows.map(({ artefact, rank }) => [artefact, `${rank}`])),
    )
  }
  if (name === 'artefact.restore_revision') expect(value.revision).toBe((input.revision ?? 0) + 2)
}

describe('every adopted example', () => {
  const plays = examples
    .filter(({ id }) => !unoffered.includes(id) && !standalone.includes(id))
    .flatMap((example) => {
      const { name, actor, input } = example.engine.operation
      // Only the form of Manage creates a share link in the write that changes groups.
      const channels: Channel[] =
        actor.kind === 'agent'
          ? ['connection']
          : actor.kind === 'service'
            ? ['service']
            : input.share_link === 'create'
              ? ['browser']
              : offered[name]
      return channels.map((channel) => [example.id, channel] as const)
    })

  it('is played by at least one client, but the one that no surface offers', () => {
    const played = new Set([...plays.map(([id]) => id), ...standalone])
    expect(examples).toHaveLength(96)
    expect(examples.map(({ id }) => id).filter((id) => !played.has(id))).toEqual(unoffered)
  })

  it.for(plays)('%s, %s', async ([id, channel], { task }) => {
    const example = named(id)
    const { expected, engine, wire } = example
    const { name, input } = engine.operation
    const operate = await replaying(example)
    const seeded = engine.before.artefacts.map(asStored).sort(bySlug)
    const { answer, asked, conforming, audit, acting, held, untouched, told } = await operate(channel)
    expect(held).toEqual(seeded)
    const after = await documents()
    const now = await state()
    const changed = Object.keys(now).filter((table) => !isDeepStrictEqual(now[table], untouched[table]))
    const same = changed.length === 0
    const page = await told()
    Object.assign(task.meta, {
      id,
      channel,
      operation: name,
      expected: { ...expected, rank: expected.rank ?? null },
      observed: {
        answer: summary(answer, page),
        audit: audit.map(({ operation, outcome, context, directory }) => ({
          operation,
          outcome,
          context,
          directory,
        })),
        exchanges: asked.map(({ path }) => path),
        shown: shown(name, answer),
        state: same ? 'unchanged' : after,
        changed,
      },
    })

    // Forge asks what the contract says it asks, once each, and records one decision.
    // The contract gives the page of owners no order: Forge describes them in the order of the slugs.
    if (name === 'admin.recovery_page')
      for (const { body } of [...asked, ...conforming])
        body.describe?.sort((one: { subject: string }, other: { subject: string }) =>
          one.subject < other.subject ? -1 : 1,
        )
    expect(asked).toEqual(conforming)
    expect(asked).toHaveLength(wire.length)
    const { outcome, context, directory } = expected.audit[0]
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ outcome, context, directory, contract_version: '2' })
    const { kind, subject, represents } = acting as {
      kind: string
      subject: string
      represents?: { subject: string }
    }
    expect(audit[0]).toMatchObject({
      operation_id: asked[0].body.operation_id,
      kind,
      subject: { instance, subject, ...(represents && { represents: represents.subject }) },
      confirmation:
        expected.reason === 'identity_mismatch'
          ? 'refused'
          : outcome === 'unavailable' && directory === null
            ? 'unavailable'
            : 'confirmed',
    })
    if (expected.outcome === 'allowed') {
      const written = expected.after === 'unchanged' ? undefined : asStored(expected.after)
      if (written && name.startsWith('artefact.create') && input.slug) written.id = input.slug
      const kept = seeded.filter((document) => document.id !== written?.id)
      expect(after).toEqual(written ? [...kept, written].sort(bySlug) : seeded)
      // A new author also gets the row that names them.
      const tables = changed.filter((table) => table !== 'members')
      if (expected.after === 'unchanged' && !(name in effects)) expect(changed).toEqual([])
      else expect(effects[name] ?? audience).toEqual(expect.arrayContaining(tables))
      if (name in effects || expected.after !== 'unchanged') expect(tables).toContain('audit_log')
      if (name === 'artefact.restore_revision') {
        const contents = (at: number) =>
          now.files
            .map((file) => file as { revision: number; path: string; sha256: string })
            .flatMap(({ revision, path, sha256 }) => (revision === at ? [[path, sha256]] : []))
        const restored = input.revision ?? 0
        expect(contents(restored + 2)).toEqual(contents(restored))
        expect(contents(restored + 2)).not.toEqual(contents(restored + 1))
      }
      if (name === 'comment.create')
        expect(now.comments).toEqual([
          expect.objectContaining({ body: 'Synthetic comment', scope: input.scope }),
        ])
      expectAllowed(example, answer)
    } else {
      expect(same).toBe(true)
      expectRefused(expected.outcome, expected.reason ?? '', name, answer, page)
    }
  })

  it('CTX-A20: standalone asks no application and applies its own rules', async (test) => {
    const { artefact } = named('CTX-A20').engine.operation.input
    let asked = 0
    const target = admit({
      ...environment,
      AUTHORITY: undefined,
      ADMIN_EMAILS: 'user-2001@example.test',
      AUTHORITY_CHANNEL: {
        fetch() {
          asked++
          return Promise.reject(new Error('Unexpected exchange'))
        },
      },
    })
    const send = start(target.env as Env)
    const browser = await mockProvider().signedIn(send, 'user-2001')
    const { access_token: bearer } = await consent(browser, undefined, send)
    const call = async (name: string, args: object) =>
      toolResult(await mcp(bearer, name, { slug: artefact, ...args }, 'tools/call', target))
    // A document that has a context from elsewhere: here the context decides nothing.
    const [stored] = named('CTX-A20').engine.before.artefacts
    const { id, context, owner, internal_access: internalAccess } = stored
    await contextualDocument({ slug: id, context, owner: owner.subject, internalAccess })
    await db
      .prepare('UPDATE artefacts SET owner_id = (SELECT member_id FROM identities WHERE subject = ?)')
      .bind(owner.subject)
      .run()
    const before = await state()
    const { value } = await call('get_artefact', {})
    const page = await browser.request(`/artefacts/${artefact}`, { headers: navigation })
    const same = isDeepStrictEqual(await state(), before)
    Object.assign(test.task.meta, {
      id: 'CTX-A20',
      channel: 'browser and connection',
      operation: 'artefact.read',
      expected: named('CTX-A20').expected,
      observed: {
        answer: { status: page.status, access: value.access },
        audit: await audits(),
        exchanges: asked,
        state: same ? 'unchanged' : 'changed',
      },
    })
    expect(same).toBe(true)
    expect([page.status, value.access]).toEqual([200, 'manager'])
    expect(value.context).toBeUndefined()
    expect(asked).toBe(0)
    expect(await audits()).toEqual([])
  })
})
