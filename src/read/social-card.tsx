import type { Runtime } from '../config'
import type { ArtefactFile } from '../core/artefact-head'
import { revisionEntry } from '../core/revision-entry'
import { socialImage } from '../core/social-covers'
import { readHeaders } from './headers'
import { socialText } from './social-text'

// A representation choice, never an access check. In-app browsers identify the app too;
// only the dedicated WhatsApp fetcher starts its User-Agent with WhatsApp/.
const previewAgent =
  /^WhatsApp\/|\b(?:facebookexternalhit|Facebot|LinkedInBot|Slackbot-LinkExpanding|Discordbot|TelegramBot|SkypeUriPreview|Twitterbot)\b/i

type Entry = {
  artefactId: string
  revision: number
  file: ArtefactFile
  shareId?: string
}

export async function socialCard(request: Request, url: URL, runtime: Runtime, entry: Entry) {
  if (!previewAgent.test(request.headers.get('User-Agent') ?? '') || request.headers.has('Range')) return null
  if (
    entry.file.path !== 'index.html' &&
    entry.file.path !==
      (await revisionEntry(runtime.env.DB, entry.artefactId, entry.revision, { cache: false }))
  )
    return null

  const headers = readHeaders()
  headers.set('Vary', 'User-Agent')
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'")
  headers.set('Referrer-Policy', 'no-referrer')
  if (request.method === 'HEAD') return new Response(null, { headers })

  const slug = url.pathname.split('/')[2]
  const [text, image] = await Promise.all([
    socialText(runtime.env.BLOBS, entry.file),
    socialImage(runtime, slug, entry),
  ])
  const title = text.title ?? slug.replaceAll('-', ' ')
  const description = text.description ?? runtime.config.name
  // Keep the address the fetcher was authorized to open, not a private canonical URL.
  const address = runtime.config.readOrigin + url.pathname
  const card = (
    <html lang={runtime.config.locale}>
      <head>
        <meta charset="utf-8" />
        <title>{title}</title>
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
      </head>
      <body />
    </html>
  )
  return new Response(`<!doctype html>${card}`, { headers })
}
