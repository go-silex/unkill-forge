import { expect, it } from 'vitest'
import { configuration } from '../src/config'
import { publish, readFile } from '../src/core/artefacts'
import { activeMember } from '../src/core/index'
import { mcpDatabase } from '../src/core/mcp-authority'
import { commitRevision } from '../src/core/revision-commit'
import { configuredEnv, setupStorage } from './http'

setupStorage()

it.each(['generation', 'credential'] as const)(
  'refuses a read and a revision commit after %s revocation',
  async (revocation) => {
    const env = configuredEnv()
    const config = configuration(env)
    if (!config) throw new Error('Expected valid configuration')
    const db = env.DB
    const memberId = crypto.randomUUID()
    const tokenId = crypto.randomUUID()
    await db.batch([
      db
        .prepare(`INSERT INTO members (id, name, kind, role, status, created_at, generation)
      VALUES (?, 'Synthetic robot', 'bot', 'admin', 'active', 1, 42)`)
        .bind(memberId),
      db
        .prepare(`INSERT INTO api_tokens (id, member_id, name, prefix, token_hash, created_at)
      VALUES (?, ?, 'Synthetic credential', 'fixture', 'fixture-hash', 1)`)
        .bind(tokenId, memberId),
    ])
    const member = await activeMember(db, memberId)
    if (!member) throw new Error('Expected an active robot')
    const guarded = { env: { ...env, DB: mcpDatabase(db, { memberId, tokenId, generation: 42 }) }, config }
    const slug = 'credential-fixture'
    await publish(guarded, member, {
      slug,
      mode: 'replace',
      expectedRevision: 0,
      files: [{ path: 'index.html', content: 'Synthetic document' }],
    })
    const artefact = await db
      .prepare('SELECT id FROM artefacts WHERE slug = ?')
      .bind(slug)
      .first<{ id: string }>()
    if (!artefact) throw new Error('Expected a published document')
    expect(await readFile(guarded, member, slug, 'index.html')).toMatchObject({ text: 'Synthetic document' })

    await (revocation === 'generation'
      ? db.prepare('UPDATE members SET generation = 43 WHERE id = ?').bind(memberId)
      : db.prepare('UPDATE api_tokens SET revoked_at = 2 WHERE id = ?').bind(tokenId)
    ).run()
    await expect(readFile(guarded, member, slug, 'index.html')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      commitRevision(guarded, member, {
        action: 'artefact.restore_revision',
        id: artefact.id,
        slug,
        current: 1,
        source: 1,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(
      await db.prepare('SELECT number FROM revisions WHERE artefact_id = ?').bind(artefact.id).all(),
    ).toMatchObject({ results: [{ number: 1 }] })
    expect(
      await db.prepare('SELECT current_revision FROM artefacts WHERE id = ?').bind(artefact.id).first(),
    ).toEqual({ current_revision: 1 })
  },
)
