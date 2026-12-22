import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DelegatedProjection } from '../src/core/actor-projection'
import { createShareLink, setVisibility } from '../src/core/artefacts'
import { delegatedAudience, setDelegatedAudience } from '../src/core/delegated-audience'
import type { GroupQuery } from '../src/core/provider-client'
import { artefact, db, delegated, grantReference } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  lookups,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { flashNavigation, manage, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

// The harness instance with the restriction on; delegated mode names no local group.
beforeEach(() => {
  runtime.config.externalSharing = { restricted: true }
})
afterEach(() => {
  runtime.config.externalSharing = { restricted: false }
})

const team = 'grp-team'
// The application's synthetic directory, every group discoverable and active.
const affiliations: Record<string, 'internal' | 'external'> = {
  [team]: 'internal',
  'grp-design': 'internal',
  'grp-client-a': 'external',
  'grp-client-b': 'external',
}
const describer = {
  async describe(refs: readonly string[]) {
    return {
      outcome: 'described',
      groups: refs.map((ref) => ({
        ref,
        discoverable: true,
        active: true,
        label: `Label ${ref}`,
        kind: 'team',
        affiliation: affiliations[ref],
      })),
    }
  },
} as unknown as GroupQuery

async function document() {
  const id = await artefact({ slug: 'doc' })
  await grantReference(id, team, 'manager')
  await grantReference(id, 'grp-client-a', 'reader', 'external')
  return id
}

async function snapshot(id: string) {
  const rows = await db.batch([
    db.prepare('SELECT visibility, internal_access FROM artefacts WHERE id = ?').bind(id),
    db
      .prepare(`SELECT delegated_group, access FROM artefact_grants WHERE artefact_id = ?
        ORDER BY delegated_group`)
      .bind(id),
    db.prepare('SELECT id FROM share_links WHERE artefact_id = ?').bind(id),
    db.prepare('SELECT action FROM audit_log WHERE artefact_id = ? ORDER BY rowid').bind(id),
  ])
  return rows.map(({ results }) => results)
}

async function refused(id: string, operation: () => Promise<unknown>) {
  const before = await snapshot(id)
  await expect(operation()).rejects.toMatchObject({ code: 'forbidden' })
  expect(await snapshot(id)).toEqual(before)
}

// A change of the visible grants, decided on a fresh presentation.
async function grants(actor: DelegatedProjection, groups: string[]) {
  const { presentation } = await delegatedAudience(runtime, actor, describer, 'doc')
  return setDelegatedAudience(runtime, actor, describer, 'doc', {
    groups: [
      { reference: team, access: 'manager' },
      ...groups.map((reference) => ({ reference, access: 'reader' as const })),
    ],
    presentation,
  })
}

describe('delegated external routes', () => {
  it('takes the capability only from the operation facts', async () => {
    const id = await document()
    // Membership of an application group named like a capability group, or administration, gives nothing.
    const manager = await delegated('user-1', { groups: [team, 'sharing'] })
    const admin = await delegated('user-2', { groups: [team], administration: { global: true, scopes: [] } })
    for (const actor of [manager, admin]) {
      await refused(id, () => grants(actor, ['grp-client-b']))
      await refused(id, () => setVisibility(runtime, actor, 'doc', 'public', id))
      await refused(id, () => createShareLink(runtime, actor, { slug: 'doc' }, id))
    }
    const capable = await delegated('user-3', { groups: [team], external_sharing: true })
    await grants(capable, ['grp-client-a', 'grp-client-b'])
    expect((await snapshot(id))[1]).toEqual([
      { delegated_group: 'grp-client-a', access: 'reader' },
      { delegated_group: 'grp-client-b', access: 'reader' },
      { delegated_group: team, access: 'manager' },
    ])
  })

  it('replaces group A with group B only with the capability, and keeps or reduces without it', async () => {
    const id = await document()
    const manager = await delegated('user-1', { groups: [team] })
    await refused(id, () => grants(manager, ['grp-client-b']))
    // Keeping the external grant while adding an internal one opens nothing; nor does removing it.
    await grants(manager, ['grp-client-a', 'grp-design'])
    await grants(manager, [])
    expect((await snapshot(id))[1]).toEqual([{ delegated_group: team, access: 'manager' }])
  })

  it('applies a withdrawal to the next operation and keeps the link already open', async () => {
    const id = await document()
    const before = await delegated('user-4', { groups: [team], external_sharing: true })
    const link = await createShareLink(runtime, before, { slug: 'doc' }, id)
    const after = await delegated('user-4', { groups: [team] })
    await refused(id, () => createShareLink(runtime, after, { slug: 'doc' }, id))
    expect((await snapshot(id))[2]).toEqual([{ id: link.id }])
  })

  it('refuses a service identity without the capability, and allows one with it', async () => {
    const id = await document()
    const robot = await delegated('robot-1', { groups: [team] }, 'service')
    await refused(id, () => createShareLink(runtime, robot, { slug: 'doc' }, id))
    const capable = await delegated('robot-2', { groups: [team], external_sharing: true }, 'service')
    await createShareLink(runtime, capable, { slug: 'doc' }, id)
  })

  it('records one lookup with the refusal over MCP, and no success or link', async () => {
    const id = await document()
    application.answer = confirm({ groups: [team] })
    const bearer = await token('user-mcp')
    const result = await toolResult(await mcp(bearer, 'create_share_link', { slug: 'doc' }))
    expect(result).toMatchObject({ isError: true, value: { error: 'forbidden', reason: 'external_sharing' } })
    expect(lookups()).toHaveLength(1)
    const entries = await audits()
    expect(entries.map(({ detail }) => [detail.operation, detail.outcome])).toEqual([
      ['mcp.create_share_link', 'denied'],
    ])
    expect(JSON.stringify(entries)).not.toMatch(/grp-|sharing/)
    expect((await snapshot(id))[2]).toEqual([])
    // Granted by the application, the next call opens the route.
    application.answer = confirm({ groups: [team], external_sharing: true })
    expect((await toolResult(await mcp(bearer, 'create_share_link', { slug: 'doc' }))).isError).toBe(false)
  })

  it('explains a refusal and an unavailable application differently, without any group', async () => {
    const id = await document()
    const session = await signedIn('member-manage', 'user-manage')
    const bearer = await token('user-mcp')
    const create = () =>
      visit(session, '/artefacts/doc', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
        body: new URLSearchParams({ action: 'create-share', artefactId: id, label: '', key: '' }).toString(),
      })
    // The page also reads the current revision.
    await db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
        VALUES (?1, 1, 'founder', 1, 'Seed', 'index.html')`)
      .bind(id)
      .run()
    application.answer = confirm({ groups: [team] })
    const before = await snapshot(id)
    const shown = await visit(session, '/artefacts/doc', { headers: flashNavigation })
    expect(await shown.text()).toContain('Without the External sharing capability')
    const refusal = await create()
    expect(refusal.status).toBe(403)
    const text = await refusal.text()
    expect(text).toContain('This would open new external access')
    expect(text).not.toContain('grp-')

    application.answer = () => 'fail'
    const unavailable = await create()
    expect(unavailable.status).toBe(503)
    expect(unavailable.headers.get('retry-after')).toBe('5')
    expect(await unavailable.text()).toContain('This is not a refusal')
    const { value } = await toolResult(await mcp(bearer, 'create_share_link', { slug: 'doc' }))
    expect(value).toMatchObject({
      error: 'unavailable',
      retryable: true,
      explanation: {
        en: expect.stringContaining('This is not a refusal'),
        fr: expect.stringContaining('Ce n’est pas un refus'),
      },
    })
    expect(value).not.toHaveProperty('reason')
    expect(await snapshot(id)).toEqual(before)
  })
})
