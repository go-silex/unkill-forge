import { describe, expect, it } from 'vitest'
import type { Runtime } from '../src/config'
import { validateConfiguration } from '../src/config'
import { projectDelegatedActor } from '../src/core/actor-projection'
import { ArtefactError } from '../src/core/artefact-error'
import { publish } from '../src/core/artefacts'
import { mcpDatabase } from '../src/core/mcp-authority'
import { runOperation } from '../src/core/operation'
import { createOwnToken } from '../src/core/own-tokens'
import { createUploads } from '../src/core/uploads'
import { manageUpload } from '../src/manage/upload'
import {
  artefact,
  bound,
  confirmation,
  db,
  delegated,
  grantLocal,
  grantReference,
  localGroup,
  localMember,
} from './actor-projection-helpers'
import {
  application,
  audits,
  confirm,
  mcp,
  runtime,
  setupDelegatedOperations,
  signedIn,
  token,
  toolResult,
  visit,
} from './delegated-operation-harness'
import { configuredEnv, setupStorage } from './http'

setupStorage()
setupDelegatedOperations()

function runtimeOf(): Runtime {
  const configured = configuredEnv()
  const result = validateConfiguration(configured)
  if (!('config' in result)) throw new Error(result.errors.join('; '))
  return { config: result.config, env: { ...configured, DB: db, BLOBS: runtime.env.BLOBS } }
}

async function digest(text: string) {
  const bytes = new TextEncoder().encode(text)
  const raw = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const sha256 = Array.from(raw, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { bytes, sha256, size: bytes.byteLength }
}

async function issue(issuer: Parameters<typeof createUploads>[1], slug: string, body = 'x') {
  const hashed = await digest(body)
  const issued = await createUploads(runtime, issuer, {
    slug,
    files: [{ path: 'index.html', size: hashed.size, sha256: hashed.sha256 }],
  })
  const file = issued.files[0]
  if (!('url' in file)) throw new Error('Expected a pending upload URL')
  return { ...hashed, url: file.url, uploadId: file.uploadId }
}

function put(url: string, target: Runtime, body: Uint8Array) {
  return manageUpload(
    new Request(url, {
      method: 'PUT',
      body,
      headers: { 'content-length': String(body.byteLength) },
    }),
    new URL(url).pathname,
    target,
  )
}

async function uploadState(uploadId: string) {
  return db.prepare('SELECT state FROM uploads WHERE upload_id = ?').bind(uploadId).first<string>('state')
}

async function storeAudits() {
  return db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'upload.store'").first<number>('n')
}

describe('delegated publication review guards', () => {
  it('refuses a capability PUT that reaches a runtime that did not issue it', async () => {
    const actor = await delegated('author')
    const standalone = runtimeOf()
    const authority = runtime.config.authority
    if (authority.mode !== 'delegated') throw new Error('Expected a delegated runtime')
    const other: Runtime = {
      ...runtime,
      config: { ...runtime.config, authority: { ...authority, instance: 'forge-other' } },
    }
    const bucket = runtime.env.BLOBS
    const refused = [
      { slug: 'issued-delegated', target: standalone, issuer: actor },
      { slug: 'issued-elsewhere', target: other, issuer: actor },
    ] as const
    for (const { slug, target, issuer } of refused) {
      const pending = await issue(issuer, slug)
      expect((await put(pending.url, target, pending.bytes)).status).toBe(404)
      expect(await uploadState(pending.uploadId)).toBe('pending')
      expect(await bucket.head(`blobs/${pending.sha256}`)).toBeNull()
    }
    const member = await localMember('issuer')
    const local = await digest('local')
    const standaloneIssued = await createUploads(
      standalone,
      { ...member, generation: 1 },
      {
        slug: 'issued-local',
        files: [{ path: 'index.html', size: local.size, sha256: local.sha256 }],
      },
    )
    const localFile = standaloneIssued.files[0]
    if (!('url' in localFile)) throw new Error('Expected a pending upload URL')
    expect((await put(localFile.url, runtime, local.bytes)).status).toBe(404)
    expect(await uploadState(localFile.uploadId)).toBe('pending')
    expect(await bucket.head(`blobs/${local.sha256}`)).toBeNull()
    expect(await storeAudits()).toBe(0)
    const same = await issue(actor, 'issued-here', 'hello')
    expect((await put(same.url, runtime, same.bytes)).status).toBe(204)
  })

  it('returns internal access only when a delegated publish meets a local group grant', async () => {
    const actor = await delegated('manager', { groups: ['desk'] })
    const id = await artefact({ slug: 'shared', internal: 'none' })
    await localGroup('locals', [])
    await grantLocal(id, 'locals', 'reader')
    await grantReference(id, 'desk', 'manager')
    const published = await publish(runtime, actor, {
      slug: 'shared',
      mode: 'replace',
      files: [{ path: 'index.html', content: 'hello' }],
      audience: { internalAccess: 'reader' },
    })
    if (!('audience' in published)) throw new Error('Expected an audience')
    expect(published.audience).toEqual({ internalAccess: 'reader' })
    expect(published.audience).not.toHaveProperty('groups')
  })

  it('leaves no attribution reference when delegated issuance is refused inside the batch', async () => {
    const subject = bound('fresh')
    const actor = await projectDelegatedActor(db, subject, confirmation(subject))
    if (!actor) throw new Error('Expected a projected actor')
    const slug = 'ranked'
    await artefact({ slug, internal: 'editor' })
    const wrapped = {
      prepare: db.prepare.bind(db),
      batch: async (statements: D1PreparedStatement[]) => {
        await db.prepare("UPDATE artefacts SET internal_access = 'none' WHERE slug = ?").bind(slug).run()
        return db.batch(statements)
      },
      exec: db.exec.bind(db),
      dump: () => db.dump(),
      withSession: (bookmark?: string) => db.withSession(bookmark),
    } as D1Database
    const guarded = { ...runtime, env: { ...runtime.env, DB: wrapped } }
    await expect(
      createUploads(guarded, actor, {
        slug,
        files: [{ path: 'index.html', size: 1, sha256: 'ab'.repeat(32) }],
      }),
    ).rejects.toBeInstanceOf(ArtefactError)
    expect(await db.prepare('SELECT count(*) AS n FROM uploads').first<number>('n')).toBe(0)
    expect(
      await db
        .prepare("SELECT count(*) AS n FROM members WHERE kind = 'delegated' AND delegated_subject = ?")
        .bind('fresh')
        .first<number>('n'),
    ).toBe(0)
  })

  it('keeps the allowed lookup audit after the credential is revoked during the write', async () => {
    const memberId = crypto.randomUUID()
    await localMember(memberId)
    await db
      .prepare(`INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
        VALUES ('team', ?, ?, 1, 0)`)
      .bind('holder', memberId)
      .run()
    const bearer = await createOwnToken(db, { id: memberId, generation: 1 }, 'Assistant', 1)
    if (!bearer) throw new Error('Expected an API token')
    const tokenId = await db
      .prepare('SELECT id FROM api_tokens WHERE member_id = ?')
      .bind(memberId)
      .first<string>('id')
    if (!tokenId) throw new Error('Expected a token id')
    const guarded = mcpDatabase(db, { memberId, generation: 1, tokenId }, true)
    const seen = await runOperation(
      { ...runtime, env: { ...runtime.env, DB: guarded } },
      'mcp.publish',
      { credential: { type: 'api-token', token: { tokenId, memberId } } },
      async () => {
        await guarded
          .prepare(`INSERT INTO audit_log (id, at, member_id, action, detail_json)
            VALUES (?1, 1, NULL, 'probe.write', '{}')`)
          .bind(crypto.randomUUID())
          .run()
        await db.prepare('UPDATE api_tokens SET revoked_at = 2 WHERE id = ?').bind(tokenId).run()
        return 'ok'
      },
    )
    expect(seen).toBe('ok')
    const lookup = (await audits())[0]
    expect(lookup?.detail.operation).toBe('mcp.publish')
    expect(lookup?.detail.outcome).toBe('allowed')
  })

  it('denies a publish after the only delegated grant is withdrawn', async () => {
    const id = await artefact({ slug: 'draft', internal: 'none' })
    await grantReference(id, 'desk', 'editor')
    const bearer = await token('editor')
    application.answer = confirm({ groups: ['desk'] })
    const hashed = await digest('asset')
    const prepared = await toolResult(
      await mcp(bearer, 'create_uploads', {
        slug: 'draft',
        files: [{ path: 'asset.bin', size: hashed.size, sha256: hashed.sha256 }],
      }),
    )
    const file = prepared.value.files[0]
    expect((await put(file.url, runtime, hashed.bytes)).status).toBe(204)
    application.answer = confirm({ groups: [] })
    const revisions = 'SELECT count(*) AS n FROM revisions WHERE artefact_id = ?'
    const before = await db.prepare(revisions).bind(id).first<number>('n')
    const refused = await toolResult(
      await mcp(bearer, 'publish', {
        slug: 'draft',
        mode: 'merge',
        files: [{ path: 'asset.bin', uploadId: file.uploadId }],
        expectedRevision: 1,
      }),
    )
    expect(refused.isError).toBe(true)
    expect(refused.value).toMatchObject({ error: 'conflict', message: 'The slug is unavailable' })
    expect(await db.prepare(revisions).bind(id).first<number>('n')).toBe(before)
    expect(await uploadState(file.uploadId)).toBe('stored')
    expect((await audits()).filter((row) => row.detail.operation === 'mcp.publish')).toEqual([
      expect.objectContaining({ detail: expect.objectContaining({ outcome: 'denied' }) }),
    ])
  })

  it('shows the catalogue navigation on a detail page whose local row is still pending', async () => {
    const id = await artefact({ slug: 'room', internal: 'reader' })
    await db
      .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, entry_path)
        VALUES (?, 1, 'founder', 1, 'index.html')`)
      .bind(id)
      .run()
    const session = await signedIn('alice', 'user-1')
    const catalogue = await visit(session, '/artefacts')
    const detail = await visit(session, '/artefacts/room')
    expect(catalogue.status).toBe(200)
    expect(detail.status).toBe(200)
    const marker = 'class="forge-nav"'
    expect(await catalogue.text()).toContain(marker)
    expect(await detail.text()).toContain(marker)
    expect(await db.prepare("SELECT status FROM members WHERE id = 'alice'").first('status')).toBe('pending')
  })
})
