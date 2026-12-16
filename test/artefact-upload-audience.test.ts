import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import {
  admin,
  botTokenContext,
  createdBotId,
  flashNavigation,
  location,
  read,
  runtime,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { BLOBS: bucket, DB: db } = env as typeof env & Pick<Env, 'BLOBS' | 'DB'>

it('requires a verified PUT for a private hash and issues reusable proof once the source is readable', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const colleague = await idp.signedIn(send, 'colleague')
  const own = forgeTools(send, await apiAccess(owner))
  const upload = forgeTools(send, await apiAccess(colleague))
  const source = 'private-source'
  const content = 'hello'
  const sha256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
  const key = `blobs/${sha256}`
  expect(
    await own('publish', {
      slug: source,
      mode: 'replace',
      files: [{ path: 'input.txt', content }],
      audience: { internalAccess: 'none' },
    }),
  ).toMatchObject({ revision: 1 })
  const incumbent = await bucket.head(key)
  if (!incumbent) throw new Error('Expected source bytes in R2')

  const path = 'copy.txt'
  const slug = 'new-copy'
  const input = { slug, files: [{ path, size: 5, sha256 }] }
  expect(await upload('read_file', { slug: source, path: 'input.txt' })).toMatchObject({
    error: 'not_found',
  })
  const share = await own('create_share_link', { slug: source })
  const sharedEntry = await send(share.url)
  expect(sharedEntry.status).toBe(302)
  expect(await (await send(new URL(location(sharedEntry).pathname, read))).text()).toBe(content)

  const first = (await upload('create_uploads', input)).files[0]
  expect(first).toMatchObject({ path, uploadId: expect.any(String), url: expect.any(String) })
  expect(first).not.toHaveProperty('alreadyStored')
  const publish = (uploadId: string) =>
    upload('publish', { slug, mode: 'replace', files: [{ path, uploadId }] })
  expect(await publish(first.uploadId)).toMatchObject({ error: 'not_found' })
  const put = (url: string, body: string) =>
    send(url, { method: 'PUT', body, headers: { 'Content-Length': '5' } })
  expect((await put(first.url, 'wrong')).status).toBe(422)
  expect(await publish(first.uploadId)).toMatchObject({ error: 'not_found' })

  const second = (await upload('create_uploads', input)).files[0]
  expect(second).toHaveProperty('url')
  expect((await put(second.url, content)).status).toBe(204)
  expect((await bucket.head(key))?.version).toBe(incumbent.version)
  expect((await bucket.list({ prefix: 'upload-verification/' })).objects).toEqual([])

  expect(await own('set_audience', { slug: source, internalAccess: 'reader' })).toMatchObject({
    internalAccess: 'reader',
  })
  const reuse = (await upload('create_uploads', input)).files[0]
  expect(reuse).toEqual({ path, uploadId: expect.any(String), alreadyStored: true })
  expect(await publish(reuse.uploadId)).toMatchObject({ revision: 1 })
  expect(await upload('read_file', { slug, path })).toMatchObject({ text: content })
  expect((await bucket.list({ prefix: 'blobs/' })).objects.map((object) => object.key)).toEqual([key])
})

it.each(['new PUT', 'existing blob PUT', 'alreadyStored'] as const)(
  'requires the current robot generation for receipts from %s',
  async (variant) => {
    const send = runtime()
    const owner = await mockProvider().signedIn(send, admin)
    const name = 'Upload fixture robot'
    expect((await owner.post('/admin/bots', { action: 'create', name })).status).toBe(303)
    const id = await createdBotId(name)
    const issued = await owner.post('/admin/bots', {
      action: 'token',
      id,
      name: 'Upload fixture token',
      ...(await botTokenContext(id)),
    })
    expect(issued.status).toBe(303)
    const tokenPage = await owner.request(location(issued), { headers: flashNavigation })
    const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await tokenPage.text())?.[1]
    if (!token) throw new Error('Expected a robot token')
    const call = forgeTools(send, token)
    const slug = 'receipt-generation'
    expect(
      await call('publish', {
        slug,
        mode: 'replace',
        files: [{ path: 'index.txt', content: 'original' }],
      }),
    ).toMatchObject({ revision: 1 })

    const receipt = async (label: string) => {
      const content = `${variant} ${label}`
      const bytes = new TextEncoder().encode(content)
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
      const path = `${label}.txt`
      if (variant === 'existing blob PUT') await bucket.put(`blobs/${sha256}`, content, { sha256 })
      if (variant === 'alreadyStored') {
        expect(
          await call('publish', {
            slug: `receipt-source-${label}`,
            mode: 'replace',
            files: [{ path: 'source.txt', content }],
          }),
        ).toMatchObject({ revision: 1 })
      }
      const result = (await call('create_uploads', { slug, files: [{ path, size: bytes.length, sha256 }] }))
        .files[0]
      if (variant === 'alreadyStored') {
        expect(result).toMatchObject({ path, alreadyStored: true })
      } else {
        expect(result).toHaveProperty('url')
        expect(result).not.toHaveProperty('alreadyStored')
        expect(
          (
            await send(result.url, {
              method: 'PUT',
              body: content,
              headers: { 'Content-Length': String(bytes.length) },
            })
          ).status,
        ).toBe(204)
      }
      return { path, uploadId: result.uploadId, content }
    }

    const stale = await receipt('stale')
    await db
      .prepare('UPDATE uploads SET member_generation = member_generation - 1 WHERE upload_id = ?')
      .bind(stale.uploadId)
      .run()
    const publish = (file: { path: string; uploadId: string }) =>
      call('publish', {
        slug,
        mode: 'merge',
        expectedRevision: 1,
        files: [{ path: file.path, uploadId: file.uploadId }],
      })
    expect(await publish(stale)).toMatchObject({ error: 'not_found' })
    expect(await call('get_artefact', { slug })).toMatchObject({
      revision: 1,
      files: [{ path: 'index.txt' }],
    })
    expect(
      (
        await db
          .prepare('SELECT number FROM revisions JOIN artefacts ON id = artefact_id WHERE slug = ?')
          .bind(slug)
          .all()
      ).results,
    ).toEqual([{ number: 1 }])
    expect(
      await db.prepare('SELECT state FROM uploads WHERE upload_id = ?').bind(stale.uploadId).first('state'),
    ).toBe('stored')

    const fresh = await receipt('fresh')
    expect(await publish(fresh)).toMatchObject({ revision: 2 })
    expect(await call('read_file', { slug, path: fresh.path })).toMatchObject({ text: fresh.content })
    expect(
      await db.prepare('SELECT state FROM uploads WHERE upload_id = ?').bind(fresh.uploadId).first('state'),
    ).toBe('consumed')
  },
)
