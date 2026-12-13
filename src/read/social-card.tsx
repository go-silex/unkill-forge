import type { Runtime } from '../config'
import type { ArtefactFile } from '../core/artefact-head'
import { revisionEntry } from '../core/revision-entry'
import { socialImage } from '../core/social-covers'
import { embedCard } from './social-head'
import { readSocialHead } from './social-text'

type Entry = {
  artefactId: string
  revision: number
  file: ArtefactFile
  shareId?: string
}

export async function socialCard(url: URL, runtime: Runtime, entry: Entry) {
  if (
    entry.file.path !== 'index.html' &&
    entry.file.path !==
      (await revisionEntry(runtime.env.DB, entry.artefactId, entry.revision, { cache: false }))
  )
    return undefined

  const slug = url.pathname.split('/')[2]
  const [head, image] = await Promise.all([
    readSocialHead(runtime.env.BLOBS, entry.file),
    socialImage(runtime, slug, entry),
  ])
  const { text } = head
  const title = text.title ?? slug.replaceAll('-', ' ')
  const description = text.description ?? runtime.config.name
  // Keep the address the fetcher was authorized to open, not a private canonical URL.
  const address = runtime.config.readOrigin + url.pathname
  const card = (
    <>
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content={runtime.config.name} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={address} />
      <meta name="twitter:card" content={image ? 'summary_large_image' : 'summary'} />
      <meta name="twitter:title" content={text.twitterTitle ?? title} />
      <meta name="twitter:description" content={text.twitterDescription ?? description} />
      {image && (
        <>
          <meta property="og:image" content={image.url} />
          <meta property="og:image:type" content={image.type} />
          <meta property="og:image:alt" content={title} />
          <meta name="twitter:image" content={image.url} />
          <meta name="twitter:image:alt" content={text.twitterTitle ?? title} />
        </>
      )}
    </>
  )
  return embedCard(head, card.toString())
}
