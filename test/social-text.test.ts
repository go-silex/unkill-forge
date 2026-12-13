import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { socialText } from '../src/read/social-text'

const bucket = (env as typeof env & { BLOBS: R2Bucket }).BLOBS

async function document(content: string) {
  const sha256 = crypto.randomUUID()
  await bucket.put(`blobs/${sha256}`, content)
  return { sha256, size: new TextEncoder().encode(content).byteLength }
}

it('prefers explicit Open Graph text and decodes entities once', async () => {
  const file = await document(`<!doctype html><html><head>
    <title>Page title</title><meta name="description" content="Standard">
    <meta name="twitter:title" content="Twitter"><meta name="twitter:description" content="Twitter description">
    <meta property="og:title" content="  Bread &amp; butter &#x1D7D9;  ">
    <meta property="og:description" content="A &quot;quote&quot; &amp;amp; more">
    </head><body>Body must not be used</body></html>`)
  expect(await socialText(bucket, file)).toEqual({
    title: 'Bread & butter 𝟙',
    description: 'A "quote" &amp; more',
  })
})

it('falls back to twitter and title without using body or scripts', async () => {
  const file = await document(`<head><title> Page\n title &amp; more </title>
    <meta property="og:title" content="  "><meta name="twitter:description" content=" Summary ">
    </head><body><script>"<meta property='og:title' content='secret'>"</script>Private body</body>`)
  expect(await socialText(bucket, file)).toEqual({ title: 'Page title & more', description: 'Summary' })
  expect(
    await socialText(
      bucket,
      await document(
        '<body>Only body<svg><title>Body title</title></svg><meta name="description" content="Body"></body>',
      ),
    ),
  ).toEqual({})
  expect(await socialText(bucket, await document(''))).toEqual({})
})

it('bounds R2 reads and output, without hiding missing blobs', async () => {
  const file = await document(
    `<title>${'a'.repeat(1000)}</title>${' '.repeat(70 * 1024)}<meta property="og:title" content="too late">`,
  )
  expect(await socialText(bucket, file)).toEqual({ title: 'a'.repeat(200) })
  await expect(socialText(bucket, { sha256: crypto.randomUUID(), size: 10 })).rejects.toThrow(
    'Missing artefact blob',
  )
})
