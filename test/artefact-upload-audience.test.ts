import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, location, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const { BLOBS: bucket } = env as typeof env & Pick<Env, 'BLOBS'>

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
