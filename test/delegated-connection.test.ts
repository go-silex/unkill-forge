import { expect, it } from 'vitest'
import { recordGrantRevocation } from '../src/core/oauth-grants'
import { artefact, db } from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  holding,
  instance,
  lookups,
  mcp,
  setupDelegatedOperations,
  toolResult,
} from './delegated-operation-harness'
import { setupStorage, runtime as standalone } from './http'
import { authorize, tokens } from './oauth-flow'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()
setupDelegatedOperations()

it('refuses an access token revoked alone during the lookup, while its grant stays valid', async () => {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'connected-person')
  const connection = await authorize(send, person, false)
  const { access_token: bearer, refresh_token: refresh } = await tokens(await connection.exchange())
  application.during = async () => {
    application.during = undefined
    expect((await connection.revoke(bearer)).status).toBe(200)
  }
  const args = { code: 'Promo', target: 'https://example.com/landing' }
  expect(await toolResult(await mcp(bearer, 'create_short_link', args))).toMatchObject({
    value: { error: 'forbidden' },
  })
  expect(await db.prepare('SELECT COUNT(*) AS n FROM short_links').first('n')).toBe(0)
  expect((await audits()).map(({ detail }) => detail.outcome)).toEqual(['denied'])
  const { access_token: next } = await tokens(await connection.refresh(refresh))
  expect((await toolResult(await mcp(next, 'create_short_link', args))).isError).toBe(false)
})

it('runs a consented connection as an agent, one lookup per call, until its grant is revoked', async () => {
  const send = standalone({ ALLOW_DCR: 'true' })
  const person = await mockProvider().signedIn(send, 'connected-person')
  const connection = await authorize(send, person, false)
  const { access_token: bearer } = await tokens(await connection.exchange())
  await artefact({ slug: 'shared' })
  application.answer = confirm(holding('reader'))
  const call = async (name: string, args: object = {}) => toolResult(await mcp(bearer, name, args))

  const listed = await call('list_artefacts')
  expect(listed.value.artefacts.map(({ slug }: { slug: string }) => slug)).toEqual(['shared'])
  const target = 'https://example.com/landing'
  expect((await call('create_short_link', { code: 'Promo', target })).isError).toBe(false)
  application.answer = confirm({ affiliation: 'external' })
  expect(await call('delete_short_link', { code: 'Promo' })).toMatchObject({ value: { error: 'forbidden' } })
  application.answer = () => 'fail'
  expect(await call('delete_short_link', { code: 'Promo' })).toMatchObject({
    value: { error: 'unavailable', retryable: true },
  })

  const represents = { kind: 'human', subject: 'connected-person' }
  expect(lookups()).toHaveLength(4)
  for (const { body } of lookups()) expect(body.actor).toMatchObject({ kind: 'agent', represents })
  const entries = (await audits()).map(({ detail }) => detail)
  expect(entries.map(({ outcome }) => outcome)).toEqual(['allowed', 'allowed', 'denied', 'unavailable'])
  for (const entry of entries)
    expect(entry).toMatchObject({ kind: 'agent', subject: { instance, represents: 'connected-person' } })

  // The grant is revoked while the application answers: the confirmed facts change nothing.
  application.answer = confirm()
  application.during = async () => {
    application.during = undefined
    const grantId = await db.prepare('SELECT grant_id FROM oauth_code_redemptions').first<string>('grant_id')
    await recordGrantRevocation(db, grantId as string, Date.now())
  }
  expect(await call('delete_short_link', { code: 'Promo' })).toMatchObject({ value: { error: 'forbidden' } })
  expect(await db.prepare('SELECT COUNT(*) AS n FROM short_links').first('n')).toBe(1)
  expect((await mcp(bearer, 'list_short_links')).status).toBe(401)
  expect(lookups()).toHaveLength(5)
})
